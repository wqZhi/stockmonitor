import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteTrendRepository } from '../db/trend-repository.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import type { MarketBar } from '../providers/types.ts'
import type { TrendEvaluation } from './domain.ts'
import { TREND_RULE_VERSION, TREND_UNIVERSE_V1 } from './rules.ts'
import { createSqliteTrendRunStore } from './store.ts'

const HASH = 'a'.repeat(64)

function evaluation(phase: TrendEvaluation['phase'] = 'FORMING'): TrendEvaluation {
  return Object.freeze({
    symbol: 'MU', asOfDate: '2026-08-21', eligibility: Object.freeze({ status: 'ELIGIBLE' }),
    phase, alignedSessions: 80, ruleVersion: TREND_RULE_VERSION,
    manifestVersion: TREND_UNIVERSE_V1.version, snapshotHash: HASH,
    evidence: Object.freeze([
      Object.freeze({ dimension: 'STRUCTURE', passed: true, explanation: 'A', metrics: Object.freeze({ latestClose: 130 }) }),
      Object.freeze({ dimension: 'RELATIVE_STRENGTH', passed: true, explanation: 'B', metrics: Object.freeze({ excessMarket20dPct: 8, excessIndustry20dPct: 4 }) }),
      Object.freeze({ dimension: 'VOLUME', passed: true, explanation: 'C', metrics: Object.freeze({ relativeVolume20d: 1.2 }) }),
      Object.freeze({ dimension: 'BREADTH', passed: true, explanation: 'D', metrics: Object.freeze({ eligiblePeers: 20, passingShare: 0.8 }) }),
    ]),
  })
}

test('sqlite trend store publishes an idempotent observation and opens a separate episode', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteTrendRepository(database)
  const store = createSqliteTrendRunStore(repository, () => '11111111-1111-4111-8111-111111111111')
  const claim = store.claimRun({
    runDate: '2026-08-21', startedAt: '2026-08-21T20:20:00.000Z',
    ruleVersion: TREND_RULE_VERSION, universeVersion: TREND_UNIVERSE_V1.version,
  })
  assert.equal(claim.state, 'CLAIMED')
  if (claim.state !== 'CLAIMED') throw new Error('expected claim')
  const input = {
    runId: claim.runId, runDate: '2026-08-21', collectedAt: '2026-08-21T20:20:00.000Z',
    providerWatermark: '2026-08-21T04:00:00.000Z',
    bars: { MU: [{ timestamp: '2026-08-21T04:00:00.000Z', open: 128, high: 132, low: 127, close: 130, volume: 1_200_000 }] },
    evaluations: [evaluation()],
  } as const

  assert.deepEqual(store.publish(input), { observations: 1, episodesChanged: 1 })
  assert.deepEqual(store.publish(input), { observations: 0, episodesChanged: 0 })
  assert.equal(repository.listObservations({ symbol: 'MU' }).length, 1)
  assert.equal(repository.findOpenEpisode('MU', TREND_RULE_VERSION)?.state, 'FORMING')
  assert.equal(repository.listStateChanges(repository.findOpenEpisode('MU', TREND_RULE_VERSION)?.id ?? '').length, 1)
  assert.equal(repository.listOutcomes().length, 3)
  database.close()
})

test('store does not open an episode when core A/B evidence is absent', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteTrendRepository(database)
  const store = createSqliteTrendRunStore(repository)
  const claim = store.claimRun({
    runDate: '2026-08-21', startedAt: '2026-08-21T20:20:00.000Z',
    ruleVersion: TREND_RULE_VERSION, universeVersion: TREND_UNIVERSE_V1.version,
  })
  if (claim.state !== 'CLAIMED') throw new Error('expected claim')
  const weak = evaluation()
  const weakEvaluation: TrendEvaluation = Object.freeze({
    ...weak,
    evidence: Object.freeze(weak.evidence.map((item) => item.dimension === 'RELATIVE_STRENGTH'
      ? Object.freeze({ ...item, passed: false }) : item)),
  })
  const result = store.publish({
    runId: claim.runId, runDate: '2026-08-21', collectedAt: '2026-08-21T20:20:00.000Z', providerWatermark: null,
    bars: { MU: [{ timestamp: '2026-08-21T04:00:00.000Z', open: 128, high: 132, low: 127, close: 130, volume: 1_200_000 }] },
    evaluations: [weakEvaluation],
  })
  assert.deepEqual(result, { observations: 1, episodesChanged: 0 })
  assert.equal(repository.findOpenEpisode('MU', TREND_RULE_VERSION), undefined)
  database.close()
})

test('store resolves exact mature episode outcomes once and leaves later horizons pending', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteTrendRepository(database)
  const store = createSqliteTrendRunStore(repository, () => '22222222-2222-4222-8222-222222222222')
  const dates: string[] = []
  const cursor = new Date('2026-01-02T00:00:00.000Z')
  while (dates.length < 6) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  const claim = store.claimRun({
    runDate: dates[0]!, startedAt: `${dates[0]}T21:00:00.000Z`,
    ruleVersion: TREND_RULE_VERSION, universeVersion: TREND_UNIVERSE_V1.version,
  })
  if (claim.state !== 'CLAIMED') throw new Error('expected claim')
  const marketBars = (start: number): readonly MarketBar[] => Object.freeze(dates.map((date, index) => Object.freeze({
    timestamp: `${date}T21:00:00.000Z`, open: start + index, high: start + index,
    low: start + index, close: start + index, volume: 1_000_000,
  })))
  store.publish({
    runId: claim.runId, runDate: dates[0]!, collectedAt: `${dates[0]}T21:00:00.000Z`,
    providerWatermark: `${dates[0]}T21:00:00.000Z`,
    bars: { MU: marketBars(100), SPY: marketBars(200) }, evaluations: [evaluation()],
  })

  const input = {
    bars: { MU: marketBars(100), SPY: marketBars(200) },
    asOfDate: dates[5]!, resolvedAt: `${dates[5]}T21:00:00.000Z`,
  } as const
  assert.equal(store.resolveOutcomes(input), 1)
  assert.equal(store.resolveOutcomes(input), 0)
  const outcomes = repository.listOutcomes()
  assert.equal(outcomes.find((item) => item.horizon === '5D')?.status, 'RESOLVED')
  assert.equal(outcomes.find((item) => item.horizon === '20D')?.status, 'PENDING')
  assert.equal(outcomes.find((item) => item.horizon === '60D')?.status, 'PENDING')
  database.close()
})

test('store ignores pending episodes opened after the requested cutoff', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteTrendRepository(database)
  const store = createSqliteTrendRunStore(repository)
  repository.createEpisode({
    id: 'future-episode', symbol: 'MU', ruleVersion: TREND_RULE_VERSION, state: 'FORMING',
    openedSessionDate: '2026-08-24', openedAt: '2026-08-24T21:00:00.000Z',
  })
  repository.createOutcomePlaceholders('future-episode', '2026-08-24T21:00:00.000Z')

  assert.equal(store.resolveOutcomes({
    bars: { MU: [], SPY: [] }, asOfDate: '2026-08-21', resolvedAt: '2026-08-21T21:00:00.000Z',
  }), 0)
  database.close()
})
