import type { DatabaseSync } from 'node:sqlite'

export const DCA_PLAN_SCHEMA_VERSION = 33

/**
 * 「我的定投」：配置与每月记录，都只追加。
 * - dca_plans：每次修改配置追加一行，最新一行是当前配置；旧配置保留，记录能追溯到当时用的是哪一版。
 * - dca_log：每月最多一行，写入即冻结。按时投了没有是纪律本身，不允许事后补改。
 */
export function applyDcaPlanMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS dca_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      monthly_amount REAL NOT NULL CHECK (monthly_amount > 0 AND monthly_amount <= 1000000),
      weights_json TEXT NOT NULL CHECK (json_valid(weights_json)),
      created_at TEXT NOT NULL CHECK (datetime(created_at) IS NOT NULL AND substr(created_at, -1) = 'Z')
    );
    CREATE TABLE IF NOT EXISTS dca_log (
      month TEXT PRIMARY KEY CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      plan_id INTEGER NOT NULL REFERENCES dca_plans(id),
      amounts_json TEXT NOT NULL CHECK (json_valid(amounts_json)),
      recorded_at TEXT NOT NULL CHECK (datetime(recorded_at) IS NOT NULL AND substr(recorded_at, -1) = 'Z')
    );
    CREATE TRIGGER IF NOT EXISTS trg_dca_plans_no_update BEFORE UPDATE ON dca_plans
    BEGIN SELECT RAISE(ABORT, 'dca plans are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_dca_plans_no_delete BEFORE DELETE ON dca_plans
    BEGIN SELECT RAISE(ABORT, 'dca plans are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_dca_log_no_update BEFORE UPDATE ON dca_log
    BEGIN SELECT RAISE(ABORT, 'dca log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_dca_log_no_delete BEFORE DELETE ON dca_log
    BEGIN SELECT RAISE(ABORT, 'dca log is append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(DCA_PLAN_SCHEMA_VERSION, '2026-10-14T00:00:00.000Z')
}
