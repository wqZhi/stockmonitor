import assert from 'node:assert/strict'
import test from 'node:test'

import { migrateDatabase, openSignalDatabase } from './database.ts'
import { RADAR_POSITION_LIFECYCLE_SCHEMA_VERSION as LATEST_SCHEMA_VERSION } from './migrations/v30-radar-position-lifecycle.ts'
import { SqliteSingleStockResearchRepository } from './single-stock-research-repository.ts'

const observation = Object.freeze({
  runId: 'run-1',
  symbol: 'AAPL',
  observedSessionDate: '2026-08-14',
  observedAt: '2026-08-14T20:20:00.000Z',
  marketDataAt: '2026-08-14T20:15:00.000Z',
  stockClose: 220,
  spyClose: 650,
  return20dPct: 8,
  spyReturn20dPct: 3,
  relativeStrength20dPct: 5,
  relativeVolume20d: 1.2,
  realizedVolatility20dPct: 24,
  regimeName: 'UPTREND' as const,
  regimeConfidence: 'HIGH' as const,
  ruleVersion: 'single-stock-forward-v1',
  outcomeMethodVersion: 'close-to-close-adjusted-v1',
  ruleSnapshotJson: '{"version":"single-stock-forward-v1"}',
  inputSnapshotJson: '{"symbol":"AAPL"}',
  snapshotSha256: 'a'.repeat(64),
})

test('migration v13 creates constrained research runs, observations, and outcome placeholders', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteSingleStockResearchRepository(database)
  const run = repository.startRun({
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  })
  const appended = repository.appendObservation(observation)

  assert.equal(run.state, 'ACTIVE')
  assert.equal(appended.inserted, true)
  assert.deepEqual(repository.listOutcomes(appended.observation.id).map(({ horizon, status }) => ({ horizon, status })), [
    { horizon: 5, status: 'PENDING' },
    { horizon: 20, status: 'PENDING' },
  ])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 13').get()?.count, 1)
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
  assert.throws(() => database.prepare(`INSERT INTO single_stock_research_runs (
    id, cycle_key, run_date, started_at, completed_at, status, error_message, rule_version,
    method_version, calendar_version, input_watermark
  ) VALUES ('invalid', 'invalid', '2026-08-15', '2026-08-15T20:00:00Z', NULL, 'FAILED', NULL,
    'single-stock-forward-v1', 'close-to-close-adjusted-v1', 'NYSE-2026-2028-v1', 'watermark')`).run())
})

test('run lifecycle is idempotent, refuses active/completed duplicates, and atomically retries failed runs', () => {
  const repository = new SqliteSingleStockResearchRepository(openSignalDatabase(':memory:'))
  const input = {
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  }
  assert.equal(repository.startRun(input).state, 'ACTIVE')
  assert.equal(repository.startRun({ ...input, id: 'run-duplicate' }).state, 'ALREADY_ACTIVE')
  assert.equal(repository.startRun({ ...input, id: 'run-other-cycle', cycleKey: 'alternate-cycle' }).state, 'ALREADY_ACTIVE')
  assert.equal(repository.startRun({
    ...input, id: 'run-future-rule', cycleKey: '2026-08-14', ruleVersion: 'single-stock-forward-v2',
  }).state, 'ACTIVE')
  repository.failRun('run-1', '2026-08-14T20:21:00.000Z', 'provider unavailable')
  const retry = repository.startRun({ ...input, id: 'run-retry', startedAt: '2026-08-14T20:22:00.000Z' })
  assert.equal(retry.state, 'ACTIVE')
  assert.equal(retry.run.id, 'run-1')
  repository.completeRun('run-1', '2026-08-14T20:23:00.000Z', 1, 0)
  assert.equal(repository.startRun({ ...input, id: 'run-after-complete' }).state, 'ALREADY_COMPLETED')
})

test('observation append is immutable/idempotent and inserts both placeholders atomically', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteSingleStockResearchRepository(database)
  repository.startRun({
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  })
  const first = repository.appendObservation(observation)
  const duplicate = repository.appendObservation({ ...observation, stockClose: 999 })
  assert.equal(duplicate.inserted, false)
  assert.equal(duplicate.observation.stockClose, 220)
  assert.equal(repository.listOutcomes(first.observation.id).length, 2)

  assert.throws(() => repository.appendObservation({ ...observation, symbol: 'MSFT', snapshotSha256: 'short' }))
  assert.equal(repository.listObservations({ symbol: 'MSFT', ruleVersion: 'single-stock-forward-v1' }).length, 0)
})

test('rolls back the observation when either horizon placeholder cannot be created', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteSingleStockResearchRepository(database)
  repository.startRun({
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  })
  database.exec(`CREATE TRIGGER reject_twenty_day_placeholder BEFORE INSERT ON single_stock_research_outcomes
    WHEN NEW.horizon = 20 BEGIN SELECT RAISE(ABORT, 'forced placeholder failure'); END`)

  assert.throws(() => repository.appendObservation(observation), /forced placeholder failure/)
  assert.equal(repository.listObservations({ symbol: 'AAPL', ruleVersion: 'single-stock-forward-v1' }).length, 0)
})

test('database rejects an observation whose run date or rule cohort does not match', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteSingleStockResearchRepository(database)
  repository.startRun({
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  })
  assert.throws(() => repository.appendObservation({
    ...observation, observedSessionDate: '2026-08-13',
  }), /match an active run date and rule/)
  assert.throws(() => repository.appendObservation({
    ...observation, ruleVersion: 'future-rule',
  }), /match an active run date and rule/)
  assert.equal(repository.listObservations().length, 0)
})

test('repairs an early v13 schema in place without losing research rows or advancing the migration version', () => {
  const database = openSignalDatabase(':memory:')
  database.exec(`
    DROP TABLE single_stock_research_outcomes;
    DROP TABLE single_stock_research_observations;
    DROP TABLE single_stock_research_runs;
    CREATE TABLE single_stock_research_runs (
      id TEXT PRIMARY KEY, cycle_key TEXT NOT NULL UNIQUE, run_date TEXT NOT NULL,
      started_at TEXT NOT NULL, completed_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
      error_message TEXT, observations_created INTEGER NOT NULL DEFAULT 0,
      outcomes_resolved INTEGER NOT NULL DEFAULT 0, rule_version TEXT NOT NULL,
      method_version TEXT NOT NULL, calendar_version TEXT NOT NULL, input_watermark TEXT NOT NULL
    );
    CREATE TABLE single_stock_research_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES single_stock_research_runs(id),
      symbol TEXT NOT NULL, observed_session_date TEXT NOT NULL, observed_at TEXT NOT NULL,
      market_data_at TEXT NOT NULL, stock_close REAL NOT NULL, spy_close REAL NOT NULL,
      return_20d_pct REAL NOT NULL, spy_return_20d_pct REAL NOT NULL,
      relative_strength_20d_pct REAL NOT NULL, relative_volume_20d REAL NOT NULL,
      realized_volatility_20d_pct REAL NOT NULL, regime_name TEXT NOT NULL,
      regime_confidence TEXT NOT NULL, rule_version TEXT NOT NULL,
      outcome_method_version TEXT NOT NULL, rule_snapshot_json TEXT NOT NULL,
      input_snapshot_json TEXT NOT NULL, snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256) = 64),
      UNIQUE (symbol, observed_session_date, rule_version)
    );
    CREATE TABLE single_stock_research_outcomes (
      observation_id INTEGER NOT NULL REFERENCES single_stock_research_observations(id),
      horizon INTEGER NOT NULL, status TEXT NOT NULL, resolved_at TEXT, resolved_session_date TEXT,
      stock_close REAL, spy_close REAL, stock_return_pct REAL, spy_return_pct REAL, excess_return_pct REAL,
      PRIMARY KEY (observation_id, horizon)
    );
    INSERT INTO single_stock_research_runs VALUES (
      'early-run', '2026-08-14', '2026-08-14', '2026-08-14T20:20:00Z', '2026-08-14T20:21:00Z',
      'COMPLETED', NULL, 1, 1, 'single-stock-forward-v1', 'close-to-close-adjusted-v1',
      'NYSE-2026-2028-v1', '2026-08-14'
    );
    INSERT INTO single_stock_research_observations VALUES (
      7, 'early-run', 'AAPL', '2026-08-14', '2026-08-14T20:20:00Z', '2026-08-14T20:15:00Z',
      220, 650, 8, 3, 5, 1.2, 24, 'UPTREND', 'HIGH', 'single-stock-forward-v1',
      'close-to-close-adjusted-v1', '{}', '{}', '${'a'.repeat(64)}'
    );
    INSERT INTO single_stock_research_outcomes VALUES
      (7, 5, 'RESOLVED', '2026-08-21T20:20:00Z', '2026-08-21', 231, 656.5, 5, 1, 4),
      (7, 20, 'PENDING', NULL, NULL, NULL, NULL, NULL, NULL, NULL);
  `)

  migrateDatabase(database)

  assert.equal(database.prepare('SELECT symbol FROM single_stock_research_observations WHERE id = 7').get()?.symbol, 'AAPL')
  assert.equal(database.prepare(`SELECT excess_return_pct FROM single_stock_research_outcomes
    WHERE observation_id = 7 AND horizon = 5`).get()?.excess_return_pct, 4)
  assert.equal(database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version,
    LATEST_SCHEMA_VERSION, 'v13 修复不得自己推进版本号；这里跟随最新迁移常量，避免每加一个迁移就断')
  const runSql = String(database.prepare(`SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'single_stock_research_runs'`).get()?.sql)
  const observationSql = String(database.prepare(`SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'single_stock_research_observations'`).get()?.sql)
  assert.doesNotMatch(runSql, /cycle_key TEXT NOT NULL UNIQUE/)
  assert.match(runSql, /status = 'RUNNING' AND completed_at IS NULL/)
  assert.match(observationSql, /snapshot_sha256 NOT GLOB/)
  assert.throws(() => database.prepare(`UPDATE single_stock_research_outcomes
    SET excess_return_pct = -1 WHERE observation_id = 7 AND horizon = 5`).run(), /immutable/)
  assert.equal(database.prepare('PRAGMA foreign_key_check').all().length, 0)
})

test('outcomes resolve pending placeholders once and can never be overwritten', () => {
  const repository = new SqliteSingleStockResearchRepository(openSignalDatabase(':memory:'))
  repository.startRun({
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  })
  const { observation: saved } = repository.appendObservation(observation)
  const outcome = {
    observationId: saved.id, horizon: 5 as const, targetSessionDate: '2026-08-21',
    resolvedAt: '2026-08-21T20:20:00.000Z', stockClose: 231, spyClose: 656.5,
    stockReturnPct: 5, spyReturnPct: 1, excessReturnPct: 4,
  }
  assert.equal(repository.resolveOutcome(outcome), true)
  assert.equal(repository.resolveOutcome({ ...outcome, stockReturnPct: -99 }), false)
  assert.equal(repository.listOutcomes(saved.id)[0]?.stockReturnPct, 5)
  assert.throws(() => repository['database'].prepare(`UPDATE single_stock_research_outcomes
    SET stock_return_pct = -99 WHERE observation_id = ? AND horizon = 5`).run(saved.id), /immutable/)
  assert.throws(() => repository['database'].prepare(`UPDATE single_stock_research_observations
    SET stock_close = 999 WHERE id = ?`).run(saved.id), /append-only/)
})

test('lists outcomes only for bounded parameterized observation ids', () => {
  const repository = new SqliteSingleStockResearchRepository(openSignalDatabase(':memory:'))
  repository.startRun({
    id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14',
  })
  const first = repository.appendObservation(observation).observation
  const second = repository.appendObservation({ ...observation, symbol: 'MSFT' }).observation

  assert.deepEqual(repository.listOutcomesForObservationIds([]), [])
  assert.deepEqual(
    repository.listOutcomesForObservationIds([second.id, second.id]).map((outcome) => outcome.observationId),
    [second.id, second.id],
  )
  assert.equal(repository.listOutcomesForObservationIds([second.id]).some((outcome) => outcome.observationId === first.id), false)
  assert.throws(() => repository.listOutcomesForObservationIds(Array.from({ length: 10_001 }, (_, index) => index + 1)), /最多/)
  assert.throws(() => repository.listOutcomesForObservationIds([0]), /正整数/)
})
