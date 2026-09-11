import type { DatabaseSync } from 'node:sqlite'

export const SIGNAL_OUTCOME_BENCHMARK_SCHEMA_VERSION = 20

const BENCHMARK_COLUMNS = [
  'spy_execution_price',
  'spy_close',
  'spy_return_pct',
  'excess_return_pct',
] as const

const ALL_NULL = BENCHMARK_COLUMNS.map((column) => `NEW.${column} IS NULL`).join(' AND ')
const ALL_PRESENT = [
  ...BENCHMARK_COLUMNS.map((column) => `NEW.${column} IS NOT NULL`),
  'NEW.spy_execution_price > 0',
  'NEW.spy_close > 0',
  'NEW.return_pct IS NOT NULL',
  'NEW.resolved_at IS NOT NULL',
].join(' AND ')

const COMPLETE = `((${ALL_NULL}) OR (${ALL_PRESENT}))`

/**
 * Adds a passive SPY benchmark to core-engine signal outcomes.
 *
 * Until now `signal_outcomes` recorded only absolute return, so a BUY signal that
 * returned +2% while SPY returned +3% was indistinguishable from a win. The single
 * stock research and Trend ledgers both already carry `spy_return_pct` /
 * `excess_return_pct`; this brings the core engine to the same standard so rule
 * versions can be compared against doing nothing.
 *
 * Additive only: four nullable columns plus an all-or-nothing integrity trigger.
 * No existing column changes meaning, and rows resolved before this migration stay
 * valid with NULL benchmarks — a benchmark may legitimately be absent (no SPY bars
 * covering the window), but it must never be written partially.
 */
export function applySignalOutcomeBenchmarkMigration(database: DatabaseSync): void {
  const existing = new Set(
    (database.prepare('PRAGMA table_info(signal_outcomes)').all() as unknown as Array<{ name: string }>)
      .map((column) => column.name),
  )
  // Legacy fixtures can call migrateDatabase on a partial database; openSignalDatabase
  // always runs SCHEMA first, so a missing table here means there is nothing to migrate.
  if (existing.size === 0) return

  for (const column of BENCHMARK_COLUMNS) {
    if (!existing.has(column)) {
      database.exec(`ALTER TABLE signal_outcomes ADD COLUMN ${column} REAL`)
    }
  }

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_outcomes_benchmark_pending
      ON signal_outcomes(resolved_at, spy_return_pct);

    DROP TRIGGER IF EXISTS trg_signal_outcomes_benchmark_insert;
    DROP TRIGGER IF EXISTS trg_signal_outcomes_benchmark_update;

    CREATE TRIGGER trg_signal_outcomes_benchmark_insert
    BEFORE INSERT ON signal_outcomes WHEN NOT ${COMPLETE}
    BEGIN
      SELECT RAISE(ABORT, 'signal outcome benchmark columns must be written together');
    END;

    CREATE TRIGGER trg_signal_outcomes_benchmark_update
    BEFORE UPDATE ON signal_outcomes WHEN NOT ${COMPLETE}
    BEGIN
      SELECT RAISE(ABORT, 'signal outcome benchmark columns must be written together');
    END;
  `)

  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(SIGNAL_OUTCOME_BENCHMARK_SCHEMA_VERSION, '2026-09-10T00:00:00.000Z')
}
