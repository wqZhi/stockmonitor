import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { evaluatePriceTrend } from './evaluator.ts'

function dates(count: number): readonly string[] {
  const output: string[] = []
  const cursor = new Date('2026-01-02T12:00:00.000Z')
  while (output.length < count) {
    const day = cursor.getUTCDay()
    if (day !== 0 && day !== 6) output.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return output
}

function bars(allDates: readonly string[], start: number, dailyGain: number, volume = 1_000): readonly MarketBar[] {
  return allDates.map((date, index) => {
    const close = start * Math.pow(1 + dailyGain, index)
    return { timestamp: `${date}T21:00:00.000Z`, open: close * 0.995, high: close * 1.01, low: close * 0.99, close, volume }
  })
}

function qualifyingInput() {
  const sessions = dates(70)
  const candidate = bars(sessions, 100, 0.01, 2_000)
  const spy = bars(sessions, 200, 0.002, 1_000)
  const smh = bars(sessions, 150, 0.004, 1_000)
  const peers = Object.fromEntries(
    ['AMD', 'AVGO', 'MU', 'QCOM'].map((symbol, offset) => [symbol, bars(sessions, 80 + offset, 0.007, 1_000)]),
  )
  return { symbol: 'NVDA', candidate, spy, smh, peers, evaluatedThrough: sessions.at(-1)!, previousPhase: 'FORMING' as const, qualifyingStreak: 3 }
}

test('evaluates transparent A/B/C/D evidence and confirms a qualified trend after 65 aligned sessions', () => {
  const result = evaluatePriceTrend(qualifyingInput())

  assert.equal(result.eligibility.status, 'ELIGIBLE')
  assert.equal(result.phase, 'CONFIRMED')
  assert.equal(result.alignedSessions, 70)
  assert.deepEqual(result.evidence.map((item) => [item.dimension, item.passed]), [
    ['STRUCTURE', true],
    ['RELATIVE_STRENGTH', true],
    ['VOLUME', true],
    ['BREADTH', true],
  ])
  assert.match(result.snapshotHash, /^[a-f0-9]{64}$/)
  assert.ok(Object.isFrozen(result))
  assert.ok(Object.isFrozen(result.evidence))
})

test('missing a benchmark is ineligible and cannot push an existing phase', () => {
  const input = qualifyingInput()
  const result = evaluatePriceTrend({ ...input, smh: [], previousPhase: 'CONFIRMED', qualifyingStreak: 99 })

  assert.deepEqual(result.eligibility, { status: 'INELIGIBLE', code: 'MISSING_BENCHMARK', message: '缺少 SPY 或 SMH 基准数据' })
  assert.equal(result.phase, 'CONFIRMED')
  assert.equal(result.evidence.length, 0)
})

test('requires at least 65 completed sessions aligned with both benchmarks', () => {
  const input = qualifyingInput()
  const result = evaluatePriceTrend({
    ...input,
    candidate: input.candidate.slice(-64),
    previousPhase: 'FORMING',
  })

  assert.equal(result.eligibility.status, 'INELIGIBLE')
  assert.equal(result.eligibility.code, 'INSUFFICIENT_HISTORY')
  assert.equal(result.phase, 'FORMING')
  assert.equal(result.alignedSessions, 64)
})

test('ignores bars after evaluatedThrough, so future data cannot change phase or snapshot', () => {
  const input = qualifyingInput()
  const futureDate = '2027-12-31'
  const futureCrash: MarketBar = { timestamp: `${futureDate}T21:00:00.000Z`, open: 1, high: 1, low: 1, close: 1, volume: 99_000 }
  const base = evaluatePriceTrend(input)
  const withFuture = evaluatePriceTrend({ ...input, candidate: [...input.candidate, futureCrash] })

  assert.deepEqual(withFuture, base)
})

test('qualified trends become EXTENDED only after a transparent extension threshold and FADED when evidence breaks', () => {
  const input = qualifyingInput()
  const confirmed = evaluatePriceTrend({ ...input, previousPhase: 'CONFIRMED' })
  assert.equal(confirmed.phase, 'EXTENDED')

  const falling = [...input.candidate.slice(0, 50), ...bars(dates(20), 40, -0.02, 500).map((item, index) => ({
    ...item,
    timestamp: input.candidate[50 + index]!.timestamp,
  }))]
  const faded = evaluatePriceTrend({ ...input, candidate: falling, previousPhase: 'CONFIRMED' })
  assert.equal(faded.eligibility.status, 'ELIGIBLE')
  assert.equal(faded.phase, 'FADED')
})

test('an EXTENDED episode remains extended while evidence holds and never regresses to CONFIRMED', () => {
  const input = qualifyingInput()
  const lessExtended = input.candidate.map((bar, index) => ({ ...bar, close: bar.close * (index === input.candidate.length - 1 ? 0.85 : 1) }))
  const result = evaluatePriceTrend({ ...input, candidate: lessExtended, previousPhase: 'EXTENDED' })
  assert.notEqual(result.phase, 'CONFIRMED')
})

test('breadth excludes stale peers and a FADED episode cannot be revived by later bars', () => {
  const input = qualifyingInput()
  const stalePeers = Object.fromEntries(
    Object.entries(input.peers).map(([symbol, peerBars]) => [symbol, peerBars.slice(0, -1)]),
  )
  const stale = evaluatePriceTrend({ ...input, peers: stalePeers })
  const breadth = stale.evidence.find((item) => item.dimension === 'BREADTH')!
  assert.deepEqual(breadth.metrics, { eligiblePeers: 0, passingShare: 0 })
  assert.equal(breadth.passed, false)

  const terminal = evaluatePriceTrend({ ...input, previousPhase: 'FADED', qualifyingStreak: 99 })
  assert.equal(terminal.phase, 'FADED')
})
