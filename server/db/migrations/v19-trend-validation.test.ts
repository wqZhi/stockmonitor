import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { applyOpportunityTrendMigration } from './v18-opportunity-trend.ts'
import { applyTrendValidationMigration } from './v19-trend-validation.ts'

function openDatabase(): DatabaseSync {
  const database = new DatabaseSync(':memory:')
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
  `)
  applyOpportunityTrendMigration(database)
  return database
}

function seedValidationLedger(database: DatabaseSync): void {
  database.exec(`
    INSERT INTO trend_universe_versions (
      id, symbols_json, symbol_count, benchmark_symbol, sector_benchmark_symbol,
      config_sha256, created_at
    ) VALUES ('semi-v1', '["AMD"]', 1, 'SPY', 'SMH', '${'a'.repeat(64)}',
      '2026-08-25T21:00:00.000Z');
    INSERT INTO trend_validation_runs (
      id, replay_key, cohort_version, universe_version_id, start_session_date,
      end_session_date, started_at, status, sessions_requested, sessions_completed,
      rule_version, baseline_version, outcome_method_version, calendar_version,
      config_json, config_sha256, input_watermark
    ) VALUES (
      'validation-1', 'semi-v1:2024-01-02:2026-08-21:v1', 'semi-price-v1', 'semi-v1',
      '2024-01-02', '2026-08-21', '2026-08-25T21:00:00.000Z', 'RUNNING', 504, 0,
      'price-volume-trend-v1', 'naive-trend-baselines-v1', 'close-to-close-adjusted-v1',
      'nyse-2026-v1', '{}', '${'b'.repeat(64)}', 'alpaca:2026-08-21'
    );
    INSERT INTO trend_baseline_episodes (
      id, episode_key, validation_run_id, cohort_version, baseline,
      baseline_version, symbol, opened_session_date, opened_at, stock_entry_close,
      spy_entry_close, evidence_json, snapshot_sha256
    ) VALUES (
      'baseline-episode-1', 'semi-v1:CLOSE_ABOVE_SMA20:AMD:2025-01-02', 'validation-1',
      'semi-price-v1', 'CLOSE_ABOVE_SMA20', 'naive-trend-baselines-v1', 'AMD', '2025-01-02',
      '2026-08-25T21:00:00.000Z', 120, 590, '{}', '${'c'.repeat(64)}'
    );
    INSERT INTO trend_baseline_outcomes (
      episode_id, horizon, status, method_version, created_at
    ) VALUES (
      'baseline-episode-1', '20D', 'PENDING', 'close-to-close-adjusted-v1',
      '2026-08-25T21:00:00.000Z'
    );
    INSERT INTO trend_validation_reports (
      id, report_key, validation_run_id, status, generated_at, minimum_sessions,
      observed_sessions, report_json, snapshot_sha256
    ) VALUES (
      'report-1', 'validation-1:initial', 'validation-1', 'INSUFFICIENT_SAMPLE',
      '2026-08-25T21:00:00.000Z', 504, 300, '{}', '${'d'.repeat(64)}'
    );
  `)
}

test('v19 creates four independent validation tables and is idempotent', () => {
  const database = openDatabase()
  applyTrendValidationMigration(database)
  applyTrendValidationMigration(database)

  const tables = database.prepare(`SELECT name FROM sqlite_master
    WHERE type = 'table' AND (
      name = 'trend_validation_runs' OR name = 'trend_baseline_episodes'
      OR name = 'trend_baseline_outcomes' OR name = 'trend_validation_reports'
    ) ORDER BY name`).all().map((row) => String(row.name))
  assert.deepEqual(tables, [
    'trend_baseline_episodes',
    'trend_baseline_outcomes',
    'trend_validation_reports',
    'trend_validation_runs',
  ])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 19').get()?.count, 1)
  assert.equal(database.prepare('PRAGMA foreign_key_check').all().length, 0)
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
})

test('v19 makes evidence and reports append-only and outcomes one-way', () => {
  const database = openDatabase()
  applyTrendValidationMigration(database)
  seedValidationLedger(database)

  assert.throws(() => database.prepare("UPDATE trend_baseline_episodes SET symbol = 'NVDA'").run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM trend_baseline_episodes').run(), /append-only/)
  assert.throws(() => database.prepare("UPDATE trend_validation_reports SET status = 'READY'").run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM trend_validation_reports').run(), /append-only/)
  assert.throws(() => database.prepare("UPDATE trend_baseline_outcomes SET status = 'PENDING'").run(), /only resolve once/)

  database.prepare(`UPDATE trend_baseline_outcomes SET status = 'RESOLVED', resolved_at = ?,
    target_session_date = ?, stock_close = ?, spy_close = ?, stock_return_pct = ?,
    spy_return_pct = ?, excess_return_pct = ? WHERE episode_id = ? AND horizon = ?`).run(
    '2026-08-25T21:01:00.000Z', '2025-01-31', 132, 601, 10, 1.8644, 8.1356,
    'baseline-episode-1', '20D',
  )
  assert.throws(() => database.prepare('UPDATE trend_baseline_outcomes SET stock_return_pct = -99').run(), /immutable/)
  assert.throws(() => database.prepare('DELETE FROM trend_baseline_outcomes').run(), /append-only/)
})

test('v19 validation runs terminate once and episode cohorts must match their run', () => {
  const database = openDatabase()
  applyTrendValidationMigration(database)
  seedValidationLedger(database)

  database.prepare(`UPDATE trend_validation_runs SET status = 'COMPLETED', completed_at = ?,
    sessions_completed = ? WHERE id = ?`).run('2026-08-25T21:02:00.000Z', 504, 'validation-1')
  assert.throws(() => database.prepare("UPDATE trend_validation_runs SET status = 'FAILED'").run(), /immutable/)
  assert.throws(() => database.prepare('DELETE FROM trend_validation_runs').run(), /append-only/)

  assert.throws(() => database.prepare(`INSERT INTO trend_baseline_episodes (
    id, episode_key, validation_run_id, cohort_version, baseline, baseline_version,
    symbol, opened_session_date, opened_at, stock_entry_close, spy_entry_close,
    evidence_json, snapshot_sha256
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'bad-episode', 'bad-key', 'validation-1', 'wrong-cohort', 'POSITIVE_RS20_VS_SPY',
    'naive-trend-baselines-v1', 'AMD', '2025-02-03', '2026-08-25T21:03:00.000Z',
    130, 600, '{}', 'e'.repeat(64),
  ), /match validation run cohort/)
})

test('v19 permits only an in-place FAILED to RUNNING reclaim without cohort or config drift', () => {
  const database = openDatabase()
  applyTrendValidationMigration(database)
  seedValidationLedger(database)

  database.prepare(`UPDATE trend_validation_runs SET status = 'FAILED', completed_at = ?,
    error_message = ?, sessions_completed = ? WHERE id = ?`).run(
    '2026-08-25T21:02:00.000Z', 'provider unavailable', 37, 'validation-1',
  )
  database.prepare(`UPDATE trend_validation_runs SET status = 'RUNNING', started_at = ?,
    completed_at = NULL, error_message = NULL, sessions_completed = 0 WHERE id = ?`).run(
    '2026-08-25T21:03:00.000Z', 'validation-1',
  )
  const reclaimed = database.prepare(`SELECT id, status, started_at AS startedAt,
    replay_key AS replayKey, cohort_version AS cohortVersion, config_sha256 AS configSha256,
    sessions_completed AS sessionsCompleted FROM trend_validation_runs WHERE id = ?`).get(
    'validation-1',
  )
  assert.deepEqual({ ...reclaimed }, {
    id: 'validation-1',
    status: 'RUNNING',
    startedAt: '2026-08-25T21:03:00.000Z',
    replayKey: 'semi-v1:2024-01-02:2026-08-21:v1',
    cohortVersion: 'semi-price-v1',
    configSha256: 'b'.repeat(64),
    sessionsCompleted: 0,
  })

  database.prepare(`UPDATE trend_validation_runs SET status = 'FAILED', completed_at = ?,
    error_message = ? WHERE id = ?`).run(
    '2026-08-25T21:04:00.000Z', 'retry failed', 'validation-1',
  )
  assert.throws(() => database.prepare(`UPDATE trend_validation_runs SET status = 'RUNNING',
    started_at = ?, completed_at = NULL, error_message = NULL, sessions_completed = 0,
    config_json = ? WHERE id = ?`).run(
    '2026-08-25T21:05:00.000Z', '{"drift":true}', 'validation-1',
  ), /reclaim cannot change cohort or config/)
})
