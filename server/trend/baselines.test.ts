import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import {
  BASELINE_MANIFEST_VERSION,
  BASELINE_RULE_VERSION,
  evaluateNaiveBaselines,
  type BaselineStateSnapshot,
} from './baselines.ts'

const INACTIVE: BaselineStateSnapshot = Object.freeze({
  CLOSE_ABOVE_SMA20: false,
  POSITIVE_RS20_VS_SPY: false,
})

test('opens both naive baseline episodes on false-to-true after 65 aligned sessions', () => {
  const dates = sessions(65)
  const result = evaluateNaiveBaselines({
    symbol: 'nvda',
    candidate: bars(dates, (index) => 100 + index),
    spy: bars(dates, (index) => 100 + index * 0.1),
    evaluatedThrough: dates.at(-1)!,
    previous: INACTIVE,
  })

  assert.deepEqual(result.eligibility, { status: 'ELIGIBLE' })
  assert.equal(result.symbol, 'NVDA')
  assert.equal(result.alignedSessions, 65)
  assert.deepEqual(result.signals.map(({ kind, active, transition }) => ({ kind, active, transition })), [
    { kind: 'CLOSE_ABOVE_SMA20', active: true, transition: 'OPEN' },
    { kind: 'POSITIVE_RS20_VS_SPY', active: true, transition: 'OPEN' },
  ])
  assert.equal(result.ruleVersion, BASELINE_RULE_VERSION)
  assert.equal(result.manifestVersion, BASELINE_MANIFEST_VERSION)
  assert.match(result.snapshotHash, /^[a-f0-9]{64}$/)
})

test('persistent true emits NONE, true-to-false closes, and a later false-to-true reopens', () => {
  const dates = sessions(65)
  const passingCandidate = bars(dates, (index) => 100 + index)
  const passingSpy = bars(dates, (index) => 100 + index * 0.1)
  const active: BaselineStateSnapshot = Object.freeze({
    CLOSE_ABOVE_SMA20: true,
    POSITIVE_RS20_VS_SPY: true,
  })

  const persistent = evaluateNaiveBaselines({
    symbol: 'NVDA', candidate: passingCandidate, spy: passingSpy,
    evaluatedThrough: dates.at(-1)!, previous: active,
  })
  assert.deepEqual(persistent.signals.map((signal) => signal.transition), ['NONE', 'NONE'])

  const failingCandidate = bars(dates, (index) => 200 - index)
  const failingSpy = bars(dates, (index) => 100 + index)
  const closed = evaluateNaiveBaselines({
    symbol: 'NVDA', candidate: failingCandidate, spy: failingSpy,
    evaluatedThrough: dates.at(-1)!, previous: active,
  })
  assert.deepEqual(closed.signals.map(({ active: isActive, transition }) => ({ active: isActive, transition })), [
    { active: false, transition: 'CLOSE' },
    { active: false, transition: 'CLOSE' },
  ])

  const reopened = evaluateNaiveBaselines({
    symbol: 'NVDA', candidate: passingCandidate, spy: passingSpy,
    evaluatedThrough: dates.at(-1)!, previous: INACTIVE,
  })
  assert.deepEqual(reopened.signals.map((signal) => signal.transition), ['OPEN', 'OPEN'])
})

test('the two baseline rules are evaluated independently', () => {
  const dates = sessions(65)
  const closeAboveButLagging = evaluateNaiveBaselines({
    symbol: 'AMD',
    candidate: bars(dates, (index) => 100 + index * 0.2),
    spy: bars(dates, (index) => 100 + index * 2),
    evaluatedThrough: dates.at(-1)!,
    previous: INACTIVE,
  })
  assert.deepEqual(closeAboveButLagging.signals.map((signal) => signal.active), [true, false])

  const latestDate = dates.at(-1)!
  const weakStructureButPositiveRs = evaluateNaiveBaselines({
    symbol: 'AMD',
    candidate: bars(dates, (index) => index === dates.length - 1 ? 90 : 100),
    spy: bars(dates, (index) => index === dates.length - 1 ? 70 : 100),
    evaluatedThrough: latestDate,
    previous: INACTIVE,
  })
  assert.deepEqual(weakStructureButPositiveRs.signals.map((signal) => signal.active), [false, true])
})

test('requires a fixed-universe symbol, candidate and SPY bars, and 65 aligned sessions', () => {
  const dates = sessions(65)
  const candidate = bars(dates, (index) => 100 + index)
  const spy = bars(dates, (index) => 100 + index * 0.1)
  const base = { candidate, spy, evaluatedThrough: dates.at(-1)!, previous: INACTIVE }

  assert.deepEqual(evaluateNaiveBaselines({ ...base, symbol: 'AAPL' }).eligibility, {
    status: 'INELIGIBLE', code: 'OUTSIDE_UNIVERSE', message: '标的不在 PRICE_TREND v1 固定候选池',
  })
  assert.deepEqual(evaluateNaiveBaselines({ ...base, symbol: 'NVDA', candidate: [] }).eligibility, {
    status: 'INELIGIBLE', code: 'MISSING_CANDIDATE', message: '缺少候选标的日线数据',
  })
  assert.deepEqual(evaluateNaiveBaselines({ ...base, symbol: 'NVDA', spy: [] }).eligibility, {
    status: 'INELIGIBLE', code: 'MISSING_SPY', message: '缺少 SPY 基准日线数据',
  })
  assert.deepEqual(evaluateNaiveBaselines({
    ...base, symbol: 'NVDA', candidate: candidate.slice(1), spy: spy.slice(1),
  }).eligibility, {
    status: 'INELIGIBLE', code: 'INSUFFICIENT_HISTORY', message: '至少需要 65 个与 SPY 对齐的已完成交易日',
  })
})

test('missing an aligned bar is not backfilled and therefore fails the 65-session warmup', () => {
  const dates = sessions(65)
  const result = evaluateNaiveBaselines({
    symbol: 'NVDA',
    candidate: bars(dates, (index) => 100 + index),
    spy: bars(dates, (index) => 100 + index).filter((_, index) => index !== 20),
    evaluatedThrough: dates.at(-1)!,
    previous: INACTIVE,
  })

  assert.equal(result.alignedSessions, 64)
  assert.equal(result.eligibility.status, 'INELIGIBLE')
})

test('weekend bars are excluded from aligned baseline sessions', () => {
  const dates = sessions(65)
  const weekendDates = ['2026-01-03', '2026-01-04']
  const candidate = bars([...dates, ...weekendDates], (index) => 100 + index)
  const spy = bars([...dates, ...weekendDates], (index) => 100 + index * 0.1)

  const result = evaluateNaiveBaselines({
    symbol: 'NVDA', candidate, spy, evaluatedThrough: dates.at(-1)!, previous: INACTIVE,
  })

  assert.equal(result.alignedSessions, 65)
})

test('historical aligned bars before the live calendar coverage remain usable for validation', () => {
  const dates: string[] = []
  const cursor = new Date('2023-01-03T00:00:00.000Z')
  while (dates.length < 65) {
    if (cursor.getUTCDay() !== 0 && cursor.getUTCDay() !== 6) dates.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  const result = evaluateNaiveBaselines({
    symbol: 'NVDA', candidate: bars(dates, (index) => 100 + index),
    spy: bars(dates, (index) => 100 + index * 0.1), evaluatedThrough: dates.at(-1)!, previous: INACTIVE,
  })
  assert.equal(result.eligibility.status, 'ELIGIBLE')
})

test('future bars cannot change the point-in-time result or snapshot hash', () => {
  const dates = sessions(67)
  const cutoff = dates[64]!
  const candidate = bars(dates.slice(0, 65), (index) => 100 + index)
  const spy = bars(dates.slice(0, 65), (index) => 100 + index * 0.1)
  const baseline = evaluateNaiveBaselines({
    symbol: 'NVDA', candidate, spy, evaluatedThrough: cutoff, previous: INACTIVE,
  })
  const poisoned = evaluateNaiveBaselines({
    symbol: 'NVDA',
    candidate: [...candidate, bar(dates[65]!, 1), bar(dates[66]!, 10_000)],
    spy: [...spy, bar(dates[65]!, 10_000), bar(dates[66]!, 1)],
    evaluatedThrough: cutoff,
    previous: INACTIVE,
  })

  assert.deepEqual(poisoned, baseline)
})

test('output is deeply immutable, deterministic under input ordering, and does not mutate inputs', () => {
  const dates = sessions(65)
  const candidate = bars(dates, (index) => 100 + index)
  const spy = bars(dates, (index) => 100 + index * 0.1)
  const candidateBefore = structuredClone(candidate)
  const input = {
    symbol: 'NVDA', candidate, spy, evaluatedThrough: dates.at(-1)!, previous: INACTIVE,
  } as const
  const ordered = evaluateNaiveBaselines(input)
  const reversed = evaluateNaiveBaselines({
    ...input,
    candidate: candidate.slice().reverse(),
    spy: spy.slice().reverse(),
  })

  assert.deepEqual(candidate, candidateBefore)
  assert.equal(reversed.snapshotHash, ordered.snapshotHash)
  assert.ok(Object.isFrozen(ordered))
  assert.ok(Object.isFrozen(ordered.eligibility))
  assert.ok(Object.isFrozen(ordered.signals))
  assert.ok(ordered.signals.every((signal) => Object.isFrozen(signal) && Object.isFrozen(signal.metrics)))
})

function sessions(count: number): readonly string[] {
  const dates: string[] = []
  const cursor = new Date('2026-01-02T00:00:00.000Z')
  while (dates.length < count) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

function bars(dates: readonly string[], closeAt: (index: number) => number): readonly MarketBar[] {
  return dates.map((date, index) => bar(date, closeAt(index)))
}

function bar(date: string, close: number): MarketBar {
  return { timestamp: `${date}T21:00:00.000Z`, open: close, high: close, low: close, close, volume: 1_000 }
}
