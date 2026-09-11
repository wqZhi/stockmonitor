import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { applyOpportunityTrendMigration } from './migrations/v18-opportunity-trend.ts'
import { applyTrendValidationMigration } from './migrations/v19-trend-validation.ts'
import { SqliteTrendValidationRepository } from './trend-validation-repository.ts'

function openRepository(): { database: DatabaseSync; repository: SqliteTrendValidationRepository } {
  const database = new DatabaseSync(':memory:')
  database.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`)
  applyOpportunityTrendMigration(database)
  applyTrendValidationMigration(database)
  database.prepare(`INSERT INTO trend_universe_versions (
    id, symbols_json, symbol_count, benchmark_symbol, sector_benchmark_symbol,
    config_sha256, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    'semi-v1', '["AMD"]', 1, 'SPY', 'SMH', 'a'.repeat(64), '2026-08-25T20:00:00.000Z',
  )
  return { database, repository: new SqliteTrendValidationRepository(database) }
}

const run = {
  id: 'validation-1', replayKey: 'semi-v1:2024-01-02:2026-08-21:v1',
  cohortVersion: 'semi-price-v1', universeVersionId: 'semi-v1',
  startSessionDate: '2024-01-02', endSessionDate: '2026-08-21',
  startedAt: '2026-08-25T20:00:00.000Z', sessionsRequested: 504,
  ruleVersion: 'price-volume-trend-v1', baselineVersion: 'naive-trend-baselines-v1',
  outcomeMethodVersion: 'close-to-close-adjusted-v1', calendarVersion: 'nyse-2026-v1',
  configJson: '{}', configSha256: 'b'.repeat(64), inputWatermark: 'alpaca:2026-08-21',
} as const

const episode = {
  id: 'baseline-1', episodeKey: 'semi-v1:CLOSE_ABOVE_SMA20:AMD:2025-01-02',
  validationRunId: run.id, cohortVersion: run.cohortVersion,
  baseline: 'CLOSE_ABOVE_SMA20', baselineVersion: run.baselineVersion,
  symbol: 'amd', openedSessionDate: '2025-01-02', openedAt: '2026-08-25T20:01:00.000Z',
  stockEntryClose: 120, spyEntryClose: 590, evidenceJson: '{"sma20":118}',
  snapshotSha256: 'c'.repeat(64),
} as const

test('validation run claim is idempotent, rejects cohort drift, and reclaims a failed row', () => {
  const { repository } = openRepository()
  assert.equal(repository.claimRun(run).state, 'CLAIMED')
  const duplicate = repository.claimRun({ ...run, id: 'duplicate' })
  assert.equal(duplicate.state, 'ALREADY_RUNNING')
  assert.equal(duplicate.run.id, run.id)
  assert.throws(() => repository.claimRun({ ...run, id: 'drift', configSha256: 'd'.repeat(64) }), /cohort.*不一致/)

  repository.failRun(run.id, '2026-08-25T20:02:00.000Z', 'temporary provider failure')
  const reclaimed = repository.claimRun({ ...run, id: 'retry', startedAt: '2026-08-25T20:03:00.000Z' })
  assert.equal(reclaimed.state, 'CLAIMED')
  assert.equal(reclaimed.run.id, run.id)
  assert.equal(reclaimed.run.status, 'RUNNING')
  assert.equal(repository.listRuns().length, 1)
})

test('baseline episode and all three placeholders append atomically and idempotently', () => {
  const { database, repository } = openRepository()
  repository.claimRun(run)
  const first = repository.appendBaselineEpisode(episode)
  const duplicate = repository.appendBaselineEpisode({ ...episode, stockEntryClose: 1 })

  assert.equal(first.inserted, true)
  assert.equal(first.episode.symbol, 'AMD')
  assert.equal(duplicate.inserted, false)
  assert.equal(duplicate.episode.stockEntryClose, 120)
  assert.deepEqual(repository.listBaselineOutcomes(episode.id).map((item) => item.horizon), ['5D', '20D', '60D'])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM trend_baseline_outcomes').get()?.count, 3)

  assert.throws(() => repository.appendBaselineEpisode({
    ...episode, id: 'bad', episodeKey: 'bad', cohortVersion: 'wrong', openedSessionDate: '2025-01-03',
  }), /cohort|match validation run cohort/)
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM trend_baseline_episodes WHERE id = 'bad'").get()?.count, 0)
})

test('outcome batches resolve once atomically and reject invalid or oversized input', () => {
  const { repository } = openRepository()
  repository.claimRun(run)
  repository.appendBaselineEpisode(episode)
  const resolutions = [
    {
      episodeId: episode.id, horizon: '5D', resolvedAt: '2026-08-25T20:05:00.000Z',
      targetSessionDate: '2025-01-10', stockClose: 126, spyClose: 596,
      stockReturnPct: 5, spyReturnPct: 1.016949, excessReturnPct: 3.983051,
    },
    {
      episodeId: episode.id, horizon: '20D', resolvedAt: '2026-08-25T20:05:00.000Z',
      targetSessionDate: '2025-01-31', stockClose: 132, spyClose: 601,
      stockReturnPct: 10, spyReturnPct: 1.864407, excessReturnPct: 8.135593,
    },
  ] as const

  assert.equal(repository.resolveOutcomeBatch(resolutions), 2)
  assert.equal(repository.resolveOutcomeBatch(resolutions), 0)
  assert.equal(repository.listBaselineOutcomes(episode.id).find((item) => item.horizon === '5D')?.stockClose, 126)

  assert.throws(() => repository.resolveOutcomeBatch([
    {
      episodeId: episode.id, horizon: '60D', resolvedAt: '2026-08-25T20:06:00.000Z',
      targetSessionDate: '2025-03-31', stockClose: 140, spyClose: 610,
      stockReturnPct: 16.6667, spyReturnPct: 3.3898, excessReturnPct: 13.2769,
    },
    { ...resolutions[0], episodeId: '' },
  ]), /episodeId/)
  assert.equal(repository.listBaselineOutcomes(episode.id).find((item) => item.horizon === '60D')?.status, 'PENDING')
  assert.throws(() => repository.resolveOutcomeBatch(Array.from({ length: 1_001 }, () => resolutions[0])), /最多/)
})

test('run completion/failure are terminal and bounded reads return frozen complete evidence', () => {
  const { repository } = openRepository()
  repository.claimRun(run)
  repository.appendBaselineEpisode(episode)
  repository.completeRun(run.id, '2026-08-25T20:10:00.000Z', 504)
  assert.equal(repository.claimRun({ ...run, id: 'later' }).state, 'ALREADY_COMPLETED')
  assert.throws(() => repository.completeRun(run.id, '2026-08-25T20:11:00.000Z', 504), /不存在或已结束/)
  assert.throws(() => repository.failRun(run.id, '2026-08-25T20:11:00.000Z', 'late'), /不存在或已结束/)

  const bundle = repository.readRunBundle(run.id)
  assert.equal(bundle?.run.status, 'COMPLETED')
  assert.equal(bundle?.episodes.length, 1)
  assert.equal(bundle?.outcomes.length, 3)
  assert.equal(bundle?.report, null)
  assert.equal(Object.isFrozen(bundle), true)
  assert.equal(Object.isFrozen(bundle?.episodes), true)
  assert.throws(() => repository.listRuns(10_001), /最多/)
  assert.throws(() => repository.listBaselineEpisodes({ symbol: "AMD' OR 1=1 --" }), /格式无效/)
})

test('validation reports append immutably and duplicate keys preserve original evidence', () => {
  const { database, repository } = openRepository()
  repository.claimRun(run)
  repository.completeRun(run.id, '2026-08-25T20:10:00.000Z', 504)
  const report = {
    id: 'report-1', reportKey: `${run.id}:final`, validationRunId: run.id,
    status: 'READY', generatedAt: '2026-08-25T20:11:00.000Z', minimumSessions: 504,
    observedSessions: 504, reportJson: '{"status":"READY"}', snapshotSha256: 'd'.repeat(64),
  } as const

  assert.equal(repository.appendReport(report).inserted, true)
  const duplicate = repository.appendReport({ ...report, id: 'duplicate', reportJson: '{}' })
  assert.equal(duplicate.inserted, false)
  assert.equal(duplicate.report.reportJson, '{"status":"READY"}')
  assert.throws(() => database.prepare("UPDATE trend_validation_reports SET status = 'DEGRADED'").run(), /append-only/)
  assert.equal(repository.readRunBundle(run.id)?.report?.id, report.id)
  assert.throws(() => repository.appendReport({ ...report, id: 'bad', reportKey: 'bad', validationRunId: 'missing' }))
})

test('repository rejects malformed boundary input and supports parameterized cohort filters', () => {
  const { repository } = openRepository()
  assert.equal(repository.readRunBundle('missing'), undefined)
  assert.throws(() => repository.claimRun({ ...run, startSessionDate: '2026-99-99' }), /startSessionDate/)
  assert.throws(() => repository.claimRun({ ...run, startSessionDate: '2026-02-30' }), /startSessionDate/)
  assert.throws(() => repository.claimRun({ ...run, configJson: '[]' }), /configJson/)
  assert.throws(() => repository.claimRun({ ...run, configSha256: 'A'.repeat(64) }), /configSha256/)
  assert.throws(() => repository.claimRun({ ...run, sessionsRequested: 0 }), /sessionsRequested/)

  repository.claimRun(run)
  repository.appendBaselineEpisode(episode)
  repository.appendBaselineEpisode({
    ...episode, id: 'baseline-2', episodeKey: 'semi-v1:POSITIVE_RS20_VS_SPY:AMD:2025-01-03',
    baseline: 'POSITIVE_RS20_VS_SPY', openedSessionDate: '2025-01-03',
  })
  assert.equal(repository.listBaselineEpisodes({
    validationRunId: run.id, baseline: 'POSITIVE_RS20_VS_SPY', limit: 1,
  }).length, 1)
  assert.equal(repository.resolveOutcomeBatch([]), 0)
  assert.throws(() => repository.completeRun(run.id, '2026-08-25T20:10:00.000Z', 503), /周期数不匹配/)
  assert.throws(() => repository.listBaselineEpisodes({ baseline: 'UNKNOWN' as never }), /baseline/)
  assert.throws(() => repository.appendBaselineEpisode({ ...episode, id: 'x', episodeKey: 'x', stockEntryClose: 0 }))
})
