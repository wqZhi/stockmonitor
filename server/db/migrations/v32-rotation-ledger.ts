import type { DatabaseSync } from 'node:sqlite'

export const ROTATION_LEDGER_SCHEMA_VERSION = 32

/**
 * 行业轮动前向账本：每个规则版本、每月、每个策略一行目标权重，写入即冻结。
 * 表现不入库——它由这些决策加真实行情随时重算，入库的只有「当时决定了什么」。
 */
export function applyRotationLedgerMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS rotation_decisions (
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      strategy TEXT NOT NULL CHECK (strategy IN ('IND_MOM', 'TSMOM', 'DUAL')),
      weights_json TEXT NOT NULL CHECK (json_valid(weights_json)),
      signal_month TEXT NOT NULL CHECK (signal_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      recorded_at TEXT NOT NULL CHECK (datetime(recorded_at) IS NOT NULL AND substr(recorded_at, -1) = 'Z'),
      PRIMARY KEY (rule_version, month, strategy)
    );
    CREATE TRIGGER IF NOT EXISTS trg_rotation_decisions_no_update
    BEFORE UPDATE ON rotation_decisions
    BEGIN SELECT RAISE(ABORT, 'rotation decisions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_rotation_decisions_no_delete
    BEFORE DELETE ON rotation_decisions
    BEGIN SELECT RAISE(ABORT, 'rotation decisions are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(ROTATION_LEDGER_SCHEMA_VERSION, '2026-10-14T00:00:00.000Z')
}
