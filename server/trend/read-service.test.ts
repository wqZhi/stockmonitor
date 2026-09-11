import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  TrendEpisode,
  TrendObservation,
  TrendOutcome,
  TrendRun,
  TrendStateChange,
} from '../db/trend-repository.ts'
import { TrendReadService, type TrendReadRepository } from './read-service.ts'

const evidenceJson = JSON.stringify({
  alignedSessions: 80,
  evidence: [
    { dimension: 'STRUCTURE', passed: true, explanation: 'A evidence', metrics: { priceToSlowAverage: 1.1 } },
    { dimension: 'RELATIVE_STRENGTH', passed: true, explanation: 'B evidence', metrics: { excessMarket20dPct: 8, excessIndustry20dPct: 3 } },
    { dimension: 'VOLUME', passed: false, explanation: 'C evidence', metrics: { relativeVolume20d: 1.2 } },
    { dimension: 'BREADTH', passed: true, explanation: 'D evidence', metrics: { eligiblePeers: 14, passingShare: 0.75 } },
  ],
})

function observation(overrides: Partial<TrendObservation> = {}): TrendObservation {
  return {
    id: 1, runId: 'run-1', symbol: 'NVDA', sessionDate: '2026-08-20',
    observedAt: '2026-08-21T01:00:00.000Z', marketDataAt: '2026-08-20T20:00:00.000Z',
    state: 'CONFIRMED', closePrice: 180, evidenceJson,
    ruleVersion: 'price-trend-shadow-v1', snapshotSha256: 'hash', ...overrides,
  }
}

function episode(overrides: Partial<TrendEpisode> = {}): TrendEpisode {
  return {
    id: 'trend-NVDA-2026-08-18-abc', symbol: 'NVDA', ruleVersion: 'price-trend-shadow-v1',
    state: 'CONFIRMED', openedSessionDate: '2026-08-18', openedAt: '2026-08-19T01:00:00.000Z',
    updatedAt: '2026-08-21T01:00:00.000Z', closedAt: null, closeReason: null, ...overrides,
  }
}

function run(overrides: Partial<TrendRun> = {}): TrendRun {
  return {
    id: 'run-1', cycleKey: 'cycle', sessionDate: '2026-08-20', universeVersionId: 'universe',
    startedAt: '2026-08-21T01:00:00.000Z', completedAt: '2026-08-21T01:01:00.000Z',
    status: 'COMPLETED', errorMessage: null, observationsCreated: 1, transitionsCreated: 1,
    ruleVersion: 'price-trend-shadow-v1', ruleSnapshotJson: '{}', snapshotSha256: 'hash',
    inputWatermark: '2026-08-20', ...overrides,
  }
}

function repository(input: Readonly<{
  observations?: readonly TrendObservation[]
  episodes?: readonly TrendEpisode[]
  runs?: readonly TrendRun[]
  changes?: readonly TrendStateChange[]
  outcomes?: readonly TrendOutcome[]
}> = {}): TrendReadRepository {
  const episodes = input.episodes ?? [episode()]
  return {
    listRuns: () => input.runs ?? [run()],
    listObservations: (filters = {}) => (input.observations ?? [observation()])
      .filter((item) => !filters.symbol || item.symbol === filters.symbol)
      .filter((item) => !filters.ruleVersion || item.ruleVersion === filters.ruleVersion),
    findEpisode: (id) => episodes.find((item) => item.id === id),
    findOpenEpisode: (symbol, ruleVersion) => episodes.find((item) => item.symbol === symbol
      && item.ruleVersion === ruleVersion && item.closedAt === null),
    listStateChanges: () => input.changes ?? [{
      id: 'change-1', transitionKey: 'key', episodeId: episodes[0]!.id, observationId: 1,
      fromState: 'FORMING', toState: 'CONFIRMED', trigger: 'DAILY_PRICE_TREND_EVALUATION',
      reason: 'FORMING → CONFIRMED', recordedAt: '2026-08-21T01:00:00.000Z',
      ruleVersion: 'price-trend-shadow-v1', snapshotJson: '{}', snapshotSha256: 'hash',
    }],
    listOutcomes: () => input.outcomes ?? [{
      episodeId: episodes[0]!.id, horizon: '5D', status: 'PENDING', resolvedAt: null,
      targetSessionDate: null, stockReturnPct: null, spyReturnPct: null, excessReturnPct: null,
      methodVersion: 'v1', createdAt: '2026-08-19T01:00:00.000Z',
    }],
  }
}

test('status and list expose the frozen Trend DTO with A-D evidence from the latest observation', () => {
  const service = new TrendReadService(repository())
  assert.deepEqual(service.getStatus('2026-08-21T12:00:00.000Z'), {
    mode: 'SHADOW', health: 'READY', enabled: true, generatedAt: '2026-08-21T12:00:00.000Z',
    lastSuccessfulSession: '2026-08-20', activeCount: 1, closedCount: 0,
    universe: { symbols: 20, benchmarks: ['SPY', 'SMH'] },
    researchBoundary: '仅基于价格、成交量和相对强度；不包含行业供需、库存或盈利预期。',
  })
  const result = service.list({ lifecycle: 'ACTIVE', limit: 20 })
  assert.equal(result.items.length, 1)
  assert.deepEqual(result.items[0], {
    id: 'trend-NVDA-2026-08-18-abc', ticker: 'NVDA', issuer: 'NVDA', lifecycle: 'ACTIVE',
    opportunityType: 'PRICE_TREND', phase: 'CONFIRMED', asOfSession: '2026-08-20',
    updatedAt: '2026-08-21T01:00:00.000Z', ruleVersion: 'price-trend-shadow-v1',
    spyRelativeStrengthPct: 8, smhRelativeStrengthPct: 3, volumeRatio: 1.2,
    peerBreadthPct: 75, coverage: { observedSessions: 80, requiredSessions: 65, observedPeers: 14, requiredPeers: 3 },
    freshness: 'CURRENT', uncertainty: '成交量证据尚未通过；仅基于价格、成交量和相对强度；不包含行业供需、库存或盈利预期。',
    evidence: [
      { grade: 'A', dimension: 'STRUCTURE', passed: true, explanation: 'A evidence', metrics: { priceToSlowAverage: 1.1 } },
      { grade: 'B', dimension: 'RELATIVE_STRENGTH', passed: true, explanation: 'B evidence', metrics: { excessMarket20dPct: 8, excessIndustry20dPct: 3 } },
      { grade: 'C', dimension: 'VOLUME', passed: false, explanation: 'C evidence', metrics: { relativeVolume20d: 1.2 } },
      { grade: 'D', dimension: 'BREADTH', passed: true, explanation: 'D evidence', metrics: { eligiblePeers: 14, passingShare: 0.75 } },
    ],
  })
})

test('detail includes timeline and malformed evidence fails closed without leaking its payload', () => {
  const broken = observation({ evidenceJson: '{"providerSecret":"do-not-leak"' })
  const service = new TrendReadService(repository({ observations: [broken] }))
  const detail = service.getDetail('trend-NVDA-2026-08-18-abc')
  assert.ok(detail)
  assert.equal(detail.freshness, 'MISSING')
  assert.equal(detail.evidence.length, 4)
  assert.equal(JSON.stringify(detail).includes('do-not-leak'), false)
  assert.deepEqual(detail.timeline, [{
    phase: 'CONFIRMED', asOfSession: '2026-08-20', recordedAt: '2026-08-21T01:00:00.000Z',
    reason: 'FORMING → CONFIRMED',
  }])
})

test('closed episodes are discoverable through outcomes and list uses an opaque stable cursor', () => {
  const closed = episode({ state: 'FADED', closedAt: '2026-08-21T01:00:00.000Z', closeReason: 'FADED' })
  const service = new TrendReadService(repository({ episodes: [closed], outcomes: [{
    episodeId: closed.id, horizon: '5D', status: 'PENDING', resolvedAt: null,
    targetSessionDate: null, stockReturnPct: null, spyReturnPct: null, excessReturnPct: null,
    methodVersion: 'v1', createdAt: closed.openedAt,
  }] }))
  const first = service.list({ lifecycle: 'CLOSED', limit: 1 })
  assert.equal(first.items[0]?.lifecycle, 'CLOSED')
  assert.equal(first.nextCursor, null)
  assert.throws(() => service.list({ lifecycle: 'ACTIVE', limit: 20, cursor: 'not-a-cursor' }), /cursor/)
})

test('status is NEVER_RUN without a completed run and DEGRADED when the latest run failed', () => {
  assert.equal(new TrendReadService(repository({ runs: [] })).getStatus().health, 'NEVER_RUN')
  assert.equal(new TrendReadService(repository({ runs: [run({ status: 'FAILED', completedAt: null })] })).getStatus().health, 'DEGRADED')
})
