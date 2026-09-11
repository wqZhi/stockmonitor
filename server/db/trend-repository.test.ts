import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { applyOpportunityTrendMigration } from './migrations/v18-opportunity-trend.ts'
import { SqliteTrendRepository } from './trend-repository.ts'

function openRepository(): { database: DatabaseSync; repository: SqliteTrendRepository } {
  const database = new DatabaseSync(':memory:')
  database.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`)
  applyOpportunityTrendMigration(database)
  return { database, repository: new SqliteTrendRepository(database) }
}

const universe = {
  id: 'semi-v1',
  symbols: ['AMD', 'MU'],
  benchmarkSymbol: 'SPY',
  sectorBenchmarkSymbol: 'SMH',
  configSha256: 'a'.repeat(64),
  createdAt: '2026-08-21T20:20:00.000Z',
} as const

const run = {
  id: 'run-1',
  cycleKey: '2026-08-21:semi-v1',
  sessionDate: '2026-08-21',
  universeVersionId: universe.id,
  startedAt: '2026-08-21T20:20:00.000Z',
  ruleVersion: 'price-volume-trend-v1',
  ruleSnapshotJson: '{}',
  snapshotSha256: 'b'.repeat(64),
  inputWatermark: '2026-08-21',
} as const

const observation = {
  runId: run.id,
  symbol: 'amd',
  sessionDate: '2026-08-21',
  observedAt: '2026-08-21T20:20:00.000Z',
  marketDataAt: '2026-08-21T20:15:00.000Z',
  state: 'FORMING',
  closePrice: 180,
  evidenceJson: '{"aboveSma50":true}',
  ruleVersion: run.ruleVersion,
  snapshotSha256: 'c'.repeat(64),
} as const

test('universe and run claims are idempotent under BEGIN IMMEDIATE', () => {
  const { repository } = openRepository()
  const firstUniverse = repository.createUniverseVersion(universe)
  const duplicateUniverse = repository.createUniverseVersion({ ...universe, symbols: ['NVDA'] })
  assert.equal(firstUniverse.inserted, true)
  assert.equal(duplicateUniverse.inserted, false)
  assert.deepEqual(duplicateUniverse.universe.symbols, ['AMD', 'MU'])

  const first = repository.claimRun(run)
  const duplicate = repository.claimRun({ ...run, id: 'run-duplicate' })
  assert.equal(first.state, 'CLAIMED')
  assert.equal(duplicate.state, 'ALREADY_RUNNING')
  assert.equal(duplicate.run.id, run.id)
  assert.throws(() => repository.claimRun({
    ...run, id: 'drift', universeVersionId: 'other-universe',
  }), /cohort 不一致/)
  repository.completeRun(run.id, '2026-08-21T20:21:00.000Z', 2, 1)
  assert.equal(repository.claimRun({ ...run, id: 'run-late' }).state, 'ALREADY_COMPLETED')
})

test('failed run can be atomically reclaimed without creating a second row', () => {
  const { repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)
  repository.failRun(run.id, '2026-08-21T20:21:00.000Z', 'provider unavailable')

  const retry = repository.claimRun({ ...run, id: 'retry', startedAt: '2026-08-21T20:22:00.000Z' })
  assert.equal(retry.state, 'CLAIMED')
  assert.equal(retry.run.id, run.id)
  assert.equal(repository.listRuns().length, 1)
})

test('completed run audit counts include rows preserved across a failed retry', () => {
  const { repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)
  const saved = repository.appendObservation(observation).observation
  repository.createEpisode({
    id: 'episode-retry', symbol: 'AMD', ruleVersion: run.ruleVersion, state: 'FORMING',
    openedSessionDate: '2026-08-21', openedAt: '2026-08-21T20:20:00.000Z',
  })
  repository.recordTransition({
    id: 'change-retry', transitionKey: 'episode-retry:FORMING:2026-08-21',
    episodeId: 'episode-retry', observationId: saved.id, fromState: null, toState: 'FORMING',
    trigger: 'DAILY_CLOSE', reason: '首次形成', recordedAt: '2026-08-21T20:20:00.000Z',
    ruleVersion: run.ruleVersion, snapshotJson: '{}', snapshotSha256: 'd'.repeat(64),
  })
  repository.failRun(run.id, '2026-08-21T20:21:00.000Z', 'temporary')
  repository.claimRun({ ...run, id: 'retry', startedAt: '2026-08-21T20:22:00.000Z' })

  repository.completeRun(run.id, '2026-08-21T20:23:00.000Z', 0, 0)

  const completed = repository.listRuns()[0]
  assert.equal(completed.observationsCreated, 1)
  assert.equal(completed.transitionsCreated, 1)
})

test('observation append normalizes symbols and remains idempotent and immutable', () => {
  const { database, repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)

  const first = repository.appendObservation(observation)
  const duplicate = repository.appendObservation({ ...observation, closePrice: 1 })
  assert.equal(first.inserted, true)
  assert.equal(first.observation.symbol, 'AMD')
  assert.equal(duplicate.inserted, false)
  assert.equal(duplicate.observation.closePrice, 180)
  assert.throws(() => database.prepare('UPDATE trend_observations SET close_price = 1').run(), /append-only/)
  assert.throws(() => repository.appendObservation({ ...observation, symbol: 'MSFT', snapshotSha256: 'short' }))
})

test('episode transition is atomic and idempotent and cannot replay a stale from-state', () => {
  const { repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)
  const savedObservation = repository.appendObservation(observation).observation
  repository.createEpisode({
    id: 'episode-1', symbol: 'AMD', ruleVersion: run.ruleVersion, state: 'FORMING',
    openedSessionDate: '2026-08-21', openedAt: '2026-08-21T20:20:00.000Z',
  })

  const transition = {
    id: 'change-1', transitionKey: 'episode-1:CONFIRMED:2026-08-21', episodeId: 'episode-1',
    observationId: savedObservation.id, fromState: 'FORMING', toState: 'CONFIRMED',
    trigger: 'DAILY_CLOSE', reason: '连续确认', recordedAt: '2026-08-21T20:20:01.000Z',
    ruleVersion: run.ruleVersion, snapshotJson: '{}', snapshotSha256: 'd'.repeat(64),
  } as const
  assert.equal(repository.recordTransition(transition).inserted, true)
  assert.equal(repository.recordTransition({ ...transition, reason: 'duplicate' }).inserted, false)
  assert.equal(repository.findEpisode('episode-1')?.state, 'CONFIRMED')
  assert.equal(repository.listStateChanges('episode-1').length, 1)

  assert.throws(() => repository.recordTransition({
    ...transition, id: 'change-2', transitionKey: 'episode-1:EXTENDED:2026-08-22',
    toState: 'EXTENDED',
  }), /当前状态不匹配/)
})

test('initial transition is append-only evidence and rejects mismatched observation cohorts', () => {
  const { repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)
  const amd = repository.appendObservation(observation).observation
  const mu = repository.appendObservation({ ...observation, symbol: 'MU' }).observation
  repository.createEpisode({
    id: 'episode-1', symbol: 'AMD', ruleVersion: run.ruleVersion, state: 'FORMING',
    openedSessionDate: '2026-08-21', openedAt: '2026-08-21T20:20:00.000Z',
  })
  const initial = {
    id: 'initial-1', transitionKey: 'episode-1:FORMING:2026-08-21', episodeId: 'episode-1',
    observationId: amd.id, fromState: null, toState: 'FORMING', trigger: 'DAILY_CLOSE',
    reason: '首次形成', recordedAt: '2026-08-21T20:20:00.000Z', ruleVersion: run.ruleVersion,
    snapshotJson: '{}', snapshotSha256: 'd'.repeat(64),
  } as const
  assert.equal(repository.recordTransition(initial).inserted, true)
  assert.equal(repository.findEpisode('episode-1')?.state, 'FORMING')
  assert.throws(() => repository.recordTransition({
    ...initial, id: 'wrong-cohort', transitionKey: 'wrong-cohort', observationId: mu.id,
  }), /match episode and observation cohort/)
})

test('outcome resolution is one-way and parameterized list filters are bounded', () => {
  const { repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)
  repository.createEpisode({
    id: 'episode-1', symbol: 'AMD', ruleVersion: run.ruleVersion, state: 'FORMING',
    openedSessionDate: '2026-08-21', openedAt: '2026-08-21T20:20:00.000Z',
  })
  repository.createOutcomePlaceholders('episode-1', '2026-08-21T20:20:00.000Z')
  const resolved = {
    episodeId: 'episode-1', horizon: '20D', resolvedAt: '2026-09-18T20:20:00.000Z',
    targetSessionDate: '2026-09-18', stockReturnPct: 8, spyReturnPct: 2,
    excessReturnPct: 6,
  } as const
  assert.equal(repository.resolveOutcome(resolved), true)
  assert.equal(repository.resolveOutcome({ ...resolved, stockReturnPct: -99 }), false)
  assert.equal(repository.listOutcomes('episode-1').find((item) => item.horizon === '20D')?.stockReturnPct, 8)

  assert.throws(() => repository.listObservations({ symbol: "AMD' OR 1=1 --" }), /格式无效/)
  assert.throws(() => repository.listObservations({ limit: 10_001 }), /最多/)
})

test('pending outcome contexts are bounded and a resolution batch is atomic and idempotent', () => {
  const { repository } = openRepository()
  repository.createUniverseVersion(universe)
  repository.claimRun(run)
  const saved = repository.appendObservation(observation).observation
  repository.createEpisode({
    id: 'episode-pending', symbol: 'AMD', ruleVersion: run.ruleVersion, state: 'FORMING',
    openedSessionDate: '2026-08-21', openedAt: '2026-08-21T20:20:00.000Z',
  })
  repository.recordTransition({
    id: 'initial-pending', transitionKey: 'episode-pending:FORMING:INITIAL',
    episodeId: 'episode-pending', observationId: saved.id, fromState: null, toState: 'FORMING',
    trigger: 'DAILY_CLOSE', reason: '首次形成', recordedAt: '2026-08-21T20:20:00.000Z',
    ruleVersion: run.ruleVersion, snapshotJson: '{}', snapshotSha256: 'd'.repeat(64),
  })
  repository.createOutcomePlaceholders('episode-pending', '2026-08-21T20:20:00.000Z')

  assert.deepEqual(repository.listPendingOutcomeContexts(2), [
    { episodeId: 'episode-pending', symbol: 'AMD', openedSessionDate: '2026-08-21', horizon: '20D' },
    { episodeId: 'episode-pending', symbol: 'AMD', openedSessionDate: '2026-08-21', horizon: '5D' },
  ])
  assert.throws(() => repository.listPendingOutcomeContexts(10_001), /最多/)

  const resolutions = [
    {
      episodeId: 'episode-pending', horizon: '5D', resolvedAt: '2026-08-28T20:00:00.000Z',
      targetSessionDate: '2026-08-28', stockReturnPct: 5, spyReturnPct: 2, excessReturnPct: 3,
    },
    {
      episodeId: 'episode-pending', horizon: '20D', resolvedAt: '2026-09-18T20:00:00.000Z',
      targetSessionDate: '2026-09-18', stockReturnPct: 12, spyReturnPct: 4, excessReturnPct: 8,
    },
  ] as const
  assert.equal(repository.resolveOutcomeBatch(resolutions), 2)
  assert.equal(repository.resolveOutcomeBatch(resolutions), 0)
  assert.equal(repository.listPendingOutcomeContexts().length, 1)

  assert.throws(() => repository.resolveOutcomeBatch([
    {
      episodeId: 'episode-pending', horizon: '60D', resolvedAt: '2026-11-16T20:00:00.000Z',
      targetSessionDate: '2026-11-16', stockReturnPct: 20, spyReturnPct: 8, excessReturnPct: 12,
    },
    { ...resolutions[0], episodeId: '' },
  ]))
  assert.equal(repository.listOutcomes('episode-pending').find((item) => item.horizon === '60D')?.status, 'PENDING')
  assert.deepEqual(repository.listEpisodes({ ruleVersion: run.ruleVersion, limit: 10 }).map((item) => item.id), ['episode-pending'])
  assert.deepEqual(repository.listEpisodes({ ruleVersion: "x' OR 1=1 --" }), [])
  assert.throws(() => repository.listEpisodes({ limit: 10_001 }), /最多/)
})
