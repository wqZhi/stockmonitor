import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteTrendRepository } from '../db/trend-repository.ts'
import { SqliteTrendValidationRepository } from '../db/trend-validation-repository.ts'
import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { TREND_RULE_VERSION, TREND_UNIVERSE_V1 } from './rules.ts'
import { runTrendValidation } from './validation-runner.ts'

function dates(count: number): readonly string[] {
  const result: string[] = []
  const cursor = new Date('2023-01-02T00:00:00.000Z')
  while (result.length < count) {
    const day = cursor.getUTCDay()
    if (day !== 0 && day !== 6) result.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return result
}

function history(sessionDates: readonly string[]): BarsBySymbol {
  return Object.freeze(Object.fromEntries(
    [...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks].map((symbol, symbolIndex) => [
      symbol,
      Object.freeze(sessionDates.map((date, index): MarketBar => {
        const benchmark = symbol === 'SPY' || symbol === 'SMH'
        const close = benchmark ? 100 + index * 0.1 : 50 + index * 0.25 + Math.sin(index / 4) * 4 + symbolIndex
        return Object.freeze({
          timestamp: `${date}T21:00:00.000Z`, open: close, high: close + 1,
          low: close - 1, close, volume: 1_000_000 + index,
        })
      })),
    ]),
  ))
}

test('validation runner persists both baselines, all cohorts and an idempotent report', () => {
  const database = openSignalDatabase(':memory:')
  const trendRepository = new SqliteTrendRepository(database)
  const validationRepository = new SqliteTrendValidationRepository(database)
  const sessionDates = dates(90)
  const bars = history(sessionDates)
  trendRepository.createUniverseVersion({
    id: TREND_UNIVERSE_V1.version,
    symbols: TREND_UNIVERSE_V1.candidates,
    benchmarkSymbol: 'SPY',
    sectorBenchmarkSymbol: 'SMH',
    configSha256: 'a'.repeat(64),
    createdAt: '2023-01-02T21:00:00.000Z',
  })
  trendRepository.createEpisode({
    id: 'trend-episode', symbol: 'NVDA', ruleVersion: TREND_RULE_VERSION, state: 'FORMING',
    openedSessionDate: sessionDates[65]!, openedAt: `${sessionDates[65]}T21:00:00.000Z`,
  })
  trendRepository.createOutcomePlaceholders('trend-episode', `${sessionDates[65]}T21:00:00.000Z`)

  const input = {
    trendRepository, validationRepository, bars,
    from: sessionDates[65]!, to: sessionDates[89]!,
    generatedAt: '2023-05-05T22:00:00.000Z',
  } as const
  const first = runTrendValidation(input)
  const second = runTrendValidation(input)

  assert.equal(first.runState, 'COMPLETED')
  assert.equal(second.runState, 'ALREADY_COMPLETED')
  assert.equal(first.report.contentHash, second.report.contentHash)
  assert.deepEqual(first.report.cohorts.map((cohort) => cohort.cohort), [
    'TREND', 'BASELINE_SMA20', 'BASELINE_RS20',
  ])
  assert.ok(first.report.cohorts[0]!.episodes >= 1)
  assert.ok(first.baselineEpisodes > 0)
  assert.deepEqual(
    [...new Set(validationRepository.listBaselineEpisodes({ limit: 10_000 }).map((episode) => episode.baseline))].sort(),
    ['CLOSE_ABOVE_SMA20', 'POSITIVE_RS20_VS_SPY'],
  )
  assert.equal(validationRepository.listRuns().length, 1)
  assert.equal(validationRepository.listRuns()[0]?.status, 'COMPLETED')
  assert.equal(validationRepository.readRunBundle(first.runId)?.report?.snapshotSha256, first.report.contentHash)
  database.close()
})

