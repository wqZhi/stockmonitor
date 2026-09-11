import assert from 'node:assert/strict'
import test from 'node:test'

import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import { TREND_UNIVERSE_V1 } from './rules.ts'
import { replayTrendHistory } from './replay.ts'
import type { TrendRunStore } from './runner.ts'

function sessions(count: number): readonly string[] {
  const dates: string[] = []
  const date = new Date('2026-04-01T00:00:00.000Z')
  while (dates.length < count) {
    const candidate = date.toISOString().slice(0, 10)
    if (isNyseTradingDay(candidate)) dates.push(candidate)
    date.setUTCDate(date.getUTCDate() + 1)
  }
  return dates
}

function barsFor(symbol: string, dates: readonly string[], futureShock = false): readonly MarketBar[] {
  const benchmark = symbol === 'SPY' || symbol === 'SMH'
  return Object.freeze(dates.map((date, index) => Object.freeze({
    timestamp: `${date}T04:00:00.000Z`,
    open: 50 + index * (benchmark ? 0.2 : 1),
    high: 51 + index * (benchmark ? 0.2 : 1),
    low: 49 + index * (benchmark ? 0.2 : 1),
    close: futureShock && index === dates.length - 1 ? 10_000 : 50.5 + index * (benchmark ? 0.2 : 1),
    volume: 1_000_000 + index * 10_000,
  })))
}

function history(dates: readonly string[], futureShock = false): BarsBySymbol {
  return Object.fromEntries(
    [...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks]
      .map((symbol) => [symbol, barsFor(symbol, dates, futureShock)]),
  )
}

function store() {
  const completed = new Set<string>()
  const evaluations = new Map<string, readonly { snapshotHash: string }[]>()
  const resolvedDates: string[] = []
  const runStore: TrendRunStore = {
    claimRun: ({ runDate }) => completed.has(runDate) ? { state: 'COMPLETED' } : { state: 'CLAIMED', runId: runDate },
    previousState: () => ({ previousPhase: 'FORMING', qualifyingStreak: 0 }),
    publish: (input) => { evaluations.set(input.runDate, input.evaluations); return { observations: input.evaluations.length, episodesChanged: 0 } },
    resolveOutcomes: ({ asOfDate }) => { resolvedDates.push(asOfDate); return 0 },
    completeRun: ({ runId }) => { completed.add(runId) },
    failRun: () => undefined,
  }
  return { runStore, completed, evaluations, resolvedDates }
}

test('replay advances session by session and a future shock cannot change an earlier snapshot', () => {
  const dates = sessions(70)
  const baseline = store()
  const poisoned = store()
  const from = dates[64]!
  const to = dates[68]!
  const baselineResult = replayTrendHistory({ store: baseline.runStore, bars: history(dates), from, to })
  const poisonedResult = replayTrendHistory({ store: poisoned.runStore, bars: history(dates, true), from, to })

  assert.equal(baselineResult.status, 'COMPLETED')
  assert.equal(baselineResult.sessionsCompleted, 5)
  assert.deepEqual(baseline.resolvedDates, dates.slice(64, 69))
  assert.deepEqual(
    baseline.evaluations.get(from)?.map((item) => item.snapshotHash),
    poisoned.evaluations.get(from)?.map((item) => item.snapshotHash),
  )
})

test('a second replay is idempotent and reports skipped completed sessions', () => {
  const dates = sessions(70)
  const state = store()
  const input = { store: state.runStore, bars: history(dates), from: dates[64]!, to: dates[66]! }
  assert.equal(replayTrendHistory(input).sessionsCompleted, 3)
  const repeated = replayTrendHistory(input)
  assert.equal(repeated.sessionsCompleted, 0)
  assert.equal(repeated.sessionsSkipped, 3)
  assert.deepEqual(state.resolvedDates, [...dates.slice(64, 67), dates[66]])
})
