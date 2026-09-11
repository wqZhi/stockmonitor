import assert from 'node:assert/strict'
import test from 'node:test'

import type { SignalLogEntry } from '../db/signal-log.ts'
import { buildContributionComparison } from './contribution-comparison.ts'
import { isNyseTradingDay } from './nyse-calendar.ts'

const outcomes = {
  '1d': { horizon: '1d' as const },
  '3d': { horizon: '3d' as const },
  '5d': { horizon: '5d' as const },
}

function signal(id: number, loggedAt: string, stage: SignalLogEntry['stage'] = 'CONFIRMED'): SignalLogEntry {
  return {
    id,
    asset: 'QQQ',
    loggedAt,
    marketDataAt: new Date(new Date(loggedAt).getTime() - 15 * 60_000).toISOString(),
    marketSession: '交易中',
    direction: 'BUY',
    stage,
    buyEvidence: 4,
    sellEvidence: 0,
    price: 100,
    ruleVersion: 'v0.2-mvp',
    outcomes,
  }
}

function maturedSignal(id: number, loggedAt: string): SignalLogEntry {
  return {
    ...signal(id, loggedAt),
    outcomes: {
      ...outcomes,
      '5d': {
        horizon: '5d',
        methodVersion: 'first-open-hilo-v2',
        resolvedAt: '2026-09-01T20:00:00.000Z',
        returnPct: 1,
      },
    },
  }
}

const specialOpens: Readonly<Record<string, number>> = {
  '2026-07-30': 100,
  '2026-07-31': 102,
  '2026-08-03': 104,
  '2026-08-04': 106,
  '2026-09-01': 108,
  '2026-09-02': 110,
}

function tradingBars(start: string, end: string) {
  const result = []
  const cursor = new Date(`${start}T12:00:00.000Z`)
  const final = new Date(`${end}T12:00:00.000Z`)
  let fallbackOpen = 100
  while (cursor.getTime() <= final.getTime()) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) {
      const open = specialOpens[date] ?? fallbackOpen
      result.push({ timestamp: `${date}T20:00:00.000Z`, open, high: open + 2, low: open - 1, close: open + 1 })
      fallbackOpen += 0.2
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return result
}

const bars = tradingBars('2026-07-30', '2026-09-02')

test('uses logged decision time and the next trading-day open, never the recorded signal price', () => {
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [
      signal(10, '2026-07-30T19:00:00.000Z', 'SETUP'),
      signal(1, '2026-08-03T19:55:00.000Z'),
    ],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
    cohortStartedAt: '2026-07-01T20:00:00.000Z',
  })

  assert.equal(comparison.entries[0].executedAt, '2026-08-04T13:30:00.000Z')
  assert.equal(comparison.entries[0].rawOpen, 106)
  assert.equal(comparison.entries[0].executionPrice, 106.053)
  assert.equal(comparison.methodVersion, 'monthly-extra-v4')
  assert.equal(comparison.conclusionAllowed, false)
  assert.equal(comparison.radar.returnPct, undefined)
})

test('executes a premarket decision at the same-day regular open', () => {
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [signal(1, '2026-08-03T12:00:00.000Z')],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
    cohortStartedAt: '2026-07-01T20:00:00.000Z',
  })

  assert.equal(comparison.entries[0].executedAt, '2026-08-03T13:30:00.000Z')
  assert.equal(comparison.entries[0].rawOpen, 104)
})

test('anchors monthly contributions to fixed cohort inception, not the first later buy signal', () => {
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [signal(1, '2026-08-03T19:55:00.000Z')],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
    cohortStartedAt: '2026-07-01T20:00:00.000Z',
  })

  assert.equal(comparison.contributions, 2)
  assert.equal(comparison.cohortStartedAt, '2026-07-01T20:00:00.000Z')
  assert.equal(comparison.windowStart, '2026-08-03T20:00:00.000Z')
})

test('reports current-rule confirmations before the first monthly contribution without treating them as fills', () => {
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [maturedSignal(1, '2026-08-04T19:55:00.000Z')],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
    cohortStartedAt: '2026-08-01T20:00:00.000Z',
  })

  assert.equal(comparison.confirmedCount, 1)
  assert.equal(comparison.executedCount, 0)
  assert.equal(comparison.maturedSampleCount, 1)
  assert.equal(comparison.pendingCount, 1)
})

test('counts only fills that actually invested available cash and gates maturity on resolved episodes', () => {
  const first = maturedSignal(1, '2026-08-03T19:55:00.000Z')
  const invalidated = signal(2, '2026-08-04T19:00:00.000Z', 'INVALIDATED')
  const noCash = maturedSignal(3, '2026-08-04T19:55:00.000Z')
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [first, invalidated, noCash],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
    cohortStartedAt: '2026-07-01T20:00:00.000Z',
  })

  assert.equal(comparison.confirmedCount, 2)
  assert.equal(comparison.executedCount, 1)
  assert.equal(comparison.entries.length, 1)
  assert.equal(comparison.maturedSampleCount, 2)
  assert.equal(comparison.pendingCount, 1)
})

test('preserved legacy outcomes never count as mature samples for the current comparison method', () => {
  const legacy = {
    ...maturedSignal(1, '2026-08-03T19:55:00.000Z'),
    outcomes: {
      ...outcomes,
      '5d': {
        horizon: '5d' as const,
        methodVersion: 'legacy-close-v0',
        resolvedAt: '2026-09-01T20:00:00.000Z',
        returnPct: 99,
      },
    },
  }
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [legacy],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
    cohortStartedAt: '2026-07-01T20:00:00.000Z',
  })

  assert.equal(comparison.executedCount, 1)
  assert.equal(comparison.maturedSampleCount, 0)
  assert.equal(comparison.conclusionAllowed, false)
})

test('keeps equal monthly cash flows and counts uninvested radar cash in ending value', () => {
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [signal(1, '2026-07-30T19:00:00.000Z', 'SETUP')],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
  })

  assert.equal(comparison.contributions, 2)
  assert.equal(comparison.radar.contributed, comparison.fixedDca.contributed)
  assert.equal(comparison.radar.cash, 200)
  assert.equal(comparison.radar.totalValue, 200)
  assert.equal(comparison.fixedDca.cash, 0)
  assert.equal(comparison.confirmedCount, 0)
})

test('does not let 20 duplicate same-day signals open the sample gate', () => {
  const confirmed = Array.from({ length: 20 }, (_, index) => signal(index + 1, '2026-08-03T19:55:00.000Z'))
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [signal(100, '2026-07-30T19:00:00.000Z', 'SETUP'), ...confirmed],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
  })

  assert.equal(comparison.status, 'RESEARCHING')
  assert.equal(comparison.confirmedCount, 1)
  assert.equal(comparison.executedCount, 1)
  assert.equal(comparison.conclusionAllowed, false)
  assert.equal(comparison.radar.returnPct, undefined)
})

test('excludes other stages, assets, rule versions, future decisions, and invalid time ordering', () => {
  const invalidTime = { ...signal(5, '2026-08-03T19:55:00.000Z'), marketDataAt: '2026-08-03T20:00:00.000Z' }
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [
      signal(1, '2026-07-30T19:00:00.000Z', 'SETUP'),
      { ...signal(2, '2026-08-03T19:55:00.000Z'), direction: 'SELL' },
      { ...signal(3, '2026-08-03T19:55:00.000Z'), asset: 'SPY' },
      { ...signal(4, '2026-08-03T19:55:00.000Z'), ruleVersion: 'v0.3' },
      invalidTime,
      signal(6, '2026-10-01T19:55:00.000Z'),
    ],
    dailyBars: bars,
    asOf: new Date('2026-09-02T20:01:00.000Z'),
  })

  assert.equal(comparison.confirmedCount, 0)
  assert.equal(comparison.entries.length, 0)
})

test('fails closed when a trading-day bar is missing instead of moving the DCA date', () => {
  const comparison = buildContributionComparison({
    asset: 'QQQ',
    ruleVersion: 'v0.2-mvp',
    signals: [signal(1, '2026-07-30T19:00:00.000Z', 'SETUP')],
    dailyBars: bars.filter((bar) => !bar.timestamp.startsWith('2026-08-03')),
    asOf: new Date('2026-09-02T20:01:00.000Z'),
  })

  assert.equal(comparison.status, 'UNAVAILABLE')
  assert.equal(comparison.contributions, 0)
  assert.equal(comparison.conclusionAllowed, false)
})

test('the sample gate and the monthly-contribution gate are separate numbers', () => {
  const comparison = buildContributionComparison({
    asset: 'SPY',
    ruleVersion: 'v0.2-mvp',
    signals: [],
    dailyBars: tradingBars('2026-07-30', '2026-09-02'),
    asOf: new Date('2026-09-02T20:00:00.000Z'),
  })

  // Reusing REQUIRED_SAMPLES for both meant lowering one silently lowered the other, and
  // it made the passive side need as many calendar months as the radar side needs signals.
  assert.equal(comparison.requiredSamples, 20)
  assert.equal(comparison.requiredContributions, 12)
  assert.notEqual(comparison.requiredSamples, comparison.requiredContributions)
})
