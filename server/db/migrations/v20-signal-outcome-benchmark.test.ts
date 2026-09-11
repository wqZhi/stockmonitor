import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { applySignalOutcomeBenchmarkMigration } from './v20-signal-outcome-benchmark.ts'

const BENCHMARK_COLUMNS = ['spy_execution_price', 'spy_close', 'spy_return_pct', 'excess_return_pct']

function openDatabase(withOutcomes = true): DatabaseSync {
  const database = new DatabaseSync(':memory:')
  database.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
  `)
  if (withOutcomes) {
    database.exec(`
      CREATE TABLE signal_outcomes (
        signal_id INTEGER NOT NULL,
        horizon TEXT NOT NULL,
        resolved_at TEXT,
        executed_at TEXT,
        execution_price REAL,
        method_version TEXT NOT NULL DEFAULT 'first-open-hilo-v2',
        price REAL,
        return_pct REAL,
        mfe_pct REAL,
        mae_pct REAL,
        PRIMARY KEY (signal_id, horizon)
      );
    `)
  }
  return database
}

function columnNames(database: DatabaseSync): string[] {
  return (database.prepare('PRAGMA table_info(signal_outcomes)').all() as unknown as Array<{ name: string }>)
    .map((column) => column.name)
}

/** A resolved row carrying a complete benchmark. */
function completeRow(signalId: number): [number, string, string, number, number, number, number, number] {
  return [signalId, '1d', '2026-08-02T20:00:00.000Z', 1.5, 601, 600, 0.5, 1]
}

const INSERT_COMPLETE = `INSERT INTO signal_outcomes
  (signal_id, horizon, resolved_at, return_pct, spy_execution_price, spy_close, spy_return_pct, excess_return_pct)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`

test('v20 adds four nullable benchmark columns and is idempotent', () => {
  const database = openDatabase()
  const before = columnNames(database)
  applySignalOutcomeBenchmarkMigration(database)
  applySignalOutcomeBenchmarkMigration(database)

  const after = columnNames(database)
  assert.deepEqual(after.slice(0, before.length), before, '既有列顺序与语义不得改变')
  for (const column of BENCHMARK_COLUMNS) assert.ok(after.includes(column), `缺少 ${column}`)
  assert.equal(
    database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 20').get()?.count, 1,
  )
})

test('v20 preserves rows resolved before the benchmark existed', () => {
  const database = openDatabase()
  database.prepare(`INSERT INTO signal_outcomes (signal_id, horizon, resolved_at, return_pct)
    VALUES (1, '1d', '2026-08-01T20:00:00.000Z', 2.5)`).run()
  applySignalOutcomeBenchmarkMigration(database)

  const row = database.prepare('SELECT return_pct, spy_return_pct, excess_return_pct FROM signal_outcomes').get()
  assert.equal(row?.return_pct, 2.5, '既有结果不得被改写')
  assert.equal(row?.spy_return_pct, null, '历史行的基准合法地缺失')
  assert.equal(row?.excess_return_pct, null)
})

test('v20 accepts an all-null benchmark and a complete benchmark', () => {
  const database = openDatabase()
  applySignalOutcomeBenchmarkMigration(database)

  database.prepare(`INSERT INTO signal_outcomes (signal_id, horizon, return_pct) VALUES (1, '1d', NULL)`).run()
  database.prepare(INSERT_COMPLETE).run(...completeRow(2))
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM signal_outcomes').get()?.count, 2)
})

test('v20 rejects a partially written benchmark on insert and on update', () => {
  const database = openDatabase()
  applySignalOutcomeBenchmarkMigration(database)

  assert.throws(
    () => database.prepare(`INSERT INTO signal_outcomes
      (signal_id, horizon, resolved_at, return_pct, spy_return_pct) VALUES (1, '1d', '2026-08-02T20:00:00.000Z', 1.5, 1)`).run(),
    /benchmark columns must be written together/,
  )

  database.prepare(INSERT_COMPLETE).run(...completeRow(2))
  assert.throws(
    () => database.prepare(`UPDATE signal_outcomes SET excess_return_pct = NULL WHERE signal_id = 2`).run(),
    /benchmark columns must be written together/,
  )
})

test('v20 rejects a benchmark without a resolved return or with a non-positive price', () => {
  const database = openDatabase()
  applySignalOutcomeBenchmarkMigration(database)

  assert.throws(
    () => database.prepare(INSERT_COMPLETE).run(1, '1d', '2026-08-02T20:00:00.000Z', null, 601, 600, 0.5, 1),
    /benchmark columns must be written together/,
    '没有 return_pct 就算不出超额收益',
  )
  assert.throws(
    () => database.prepare(INSERT_COMPLETE).run(2, '1d', '2026-08-02T20:00:00.000Z', 1.5, 0, 600, 0.5, 1),
    /benchmark columns must be written together/,
    'SPY 执行价必须为正',
  )
  assert.throws(
    () => database.prepare(INSERT_COMPLETE).run(3, '1d', null, 1.5, 601, 600, 0.5, 1),
    /benchmark columns must be written together/,
    '未解析的行不得携带基准',
  )
})

test('v20 is a no-op on a partial database that has no signal_outcomes table', () => {
  const database = openDatabase(false)
  applySignalOutcomeBenchmarkMigration(database)
  assert.equal(
    database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 20').get()?.count, 0,
    '没有可迁移的表就不应记录该版本',
  )
})
