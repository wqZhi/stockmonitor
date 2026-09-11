import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { applyOpportunityTrendMigration } from './v18-opportunity-trend.ts'

function openDatabase(): DatabaseSync {
  const database = new DatabaseSync(':memory:')
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
  `)
  return database
}

test('v18 creates six independent trend tables and is idempotent', () => {
  const database = openDatabase()
  applyOpportunityTrendMigration(database)
  applyOpportunityTrendMigration(database)

  const tables = database.prepare(`SELECT name FROM sqlite_master
    WHERE type = 'table' AND name LIKE 'trend_%' ORDER BY name`).all()
    .map((row) => String(row.name))
  assert.deepEqual(tables, [
    'trend_episodes',
    'trend_observations',
    'trend_outcomes',
    'trend_runs',
    'trend_state_changes',
    'trend_universe_versions',
  ])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 18').get()?.count, 1)
  assert.equal(database.prepare('PRAGMA foreign_key_check').all().length, 0)
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
})

test('v18 enforces immutable observations and state changes plus one-way outcomes', () => {
  const database = openDatabase()
  applyOpportunityTrendMigration(database)
  database.exec(`
    INSERT INTO trend_universe_versions (
      id, symbols_json, symbol_count, benchmark_symbol, sector_benchmark_symbol,
      config_sha256, created_at
    ) VALUES ('semi-v1', '["AMD"]', 1, 'SPY', 'SMH', '${'a'.repeat(64)}',
      '2026-08-21T20:20:00.000Z');
    INSERT INTO trend_runs (
      id, cycle_key, session_date, universe_version_id, started_at, status,
      rule_version, rule_snapshot_json, snapshot_sha256, input_watermark
    ) VALUES ('run-1', '2026-08-21:semi-v1', '2026-08-21', 'semi-v1',
      '2026-08-21T20:20:00.000Z', 'RUNNING', 'price-volume-trend-v1', '{}',
      '${'b'.repeat(64)}', '2026-08-21');
    INSERT INTO trend_observations (
      run_id, symbol, session_date, observed_at, market_data_at, state,
      close_price, evidence_json, rule_version, snapshot_sha256
    ) VALUES ('run-1', 'AMD', '2026-08-21', '2026-08-21T20:20:00.000Z',
      '2026-08-21T20:15:00.000Z', 'FORMING', 180, '{}', 'price-volume-trend-v1',
      '${'c'.repeat(64)}');
    INSERT INTO trend_episodes (
      id, symbol, rule_version, state, opened_session_date, opened_at, updated_at
    ) VALUES ('episode-1', 'AMD', 'price-volume-trend-v1', 'FORMING', '2026-08-21',
      '2026-08-21T20:20:00.000Z', '2026-08-21T20:20:00.000Z');
    INSERT INTO trend_state_changes (
      id, transition_key, episode_id, observation_id, from_state, to_state,
      trigger, reason, recorded_at, rule_version, snapshot_json, snapshot_sha256
    ) VALUES ('change-1', 'episode-1:FORMING:2026-08-21', 'episode-1', 1, NULL,
      'FORMING', 'DAILY_CLOSE', '首次形成', '2026-08-21T20:20:00.000Z',
      'price-volume-trend-v1', '{}', '${'d'.repeat(64)}');
    INSERT INTO trend_outcomes (
      episode_id, horizon, status, method_version, created_at
    ) VALUES ('episode-1', '20D', 'PENDING', 'close-to-close-adjusted-v1',
      '2026-08-21T20:20:00.000Z');
  `)

  assert.throws(() => database.prepare('UPDATE trend_observations SET close_price = 1').run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM trend_observations').run(), /append-only/)
  assert.throws(() => database.prepare("UPDATE trend_state_changes SET reason = 'changed'").run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM trend_state_changes').run(), /append-only/)
  assert.throws(() => database.prepare("UPDATE trend_outcomes SET status = 'PENDING'").run(), /only resolve once/)

  database.prepare(`UPDATE trend_outcomes SET status = 'RESOLVED', resolved_at = ?,
    target_session_date = ?, stock_return_pct = ?, spy_return_pct = ?, excess_return_pct = ?
    WHERE episode_id = ? AND horizon = ?`).run(
    '2026-09-18T20:20:00.000Z', '2026-09-18', 8, 2, 6, 'episode-1', '20D',
  )
  assert.throws(() => database.prepare('UPDATE trend_outcomes SET stock_return_pct = -99').run(), /immutable/)
  assert.throws(() => database.prepare('DELETE FROM trend_outcomes').run(), /append-only/)
})

test('trend observations must belong to the matching active run cohort', () => {
  const database = openDatabase()
  applyOpportunityTrendMigration(database)
  database.exec(`
    INSERT INTO trend_universe_versions (
      id, symbols_json, symbol_count, benchmark_symbol, config_sha256, created_at
    ) VALUES ('v1', '["AMD"]', 1, 'SPY', '${'a'.repeat(64)}', '2026-08-21T20:20:00.000Z');
    INSERT INTO trend_runs (
      id, cycle_key, session_date, universe_version_id, started_at, status,
      rule_version, rule_snapshot_json, snapshot_sha256, input_watermark
    ) VALUES ('run-1', 'cycle-1', '2026-08-21', 'v1', '2026-08-21T20:20:00.000Z',
      'RUNNING', 'trend-v1', '{}', '${'b'.repeat(64)}', '2026-08-21');
  `)

  assert.throws(() => database.prepare(`INSERT INTO trend_observations (
    run_id, symbol, session_date, observed_at, market_data_at, state,
    close_price, evidence_json, rule_version, snapshot_sha256
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'run-1', 'AMD', '2026-08-20', '2026-08-21T20:20:00.000Z',
    '2026-08-21T20:15:00.000Z', 'FORMING', 180, '{}', 'trend-v1', 'c'.repeat(64),
  ), /match an active run/)
})
