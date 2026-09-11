import type { DatabaseSync } from 'node:sqlite'

export const WHEEL_SCHEMA_VERSION = 14

export function applyWheelMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS wheel_settings (
      id TEXT PRIMARY KEY CHECK (id = 'local'),
      dte_min INTEGER NOT NULL DEFAULT 30 CHECK (dte_min BETWEEN 1 AND 365),
      dte_max INTEGER NOT NULL DEFAULT 45 CHECK (dte_max BETWEEN dte_min AND 365),
      delta_min_bps INTEGER NOT NULL DEFAULT 1500 CHECK (delta_min_bps BETWEEN 1 AND 10000),
      delta_max_bps INTEGER NOT NULL DEFAULT 2500 CHECK (delta_max_bps BETWEEN delta_min_bps AND 10000),
      iv_min_bps INTEGER NOT NULL DEFAULT 2000 CHECK (iv_min_bps BETWEEN 0 AND 10000),
      iv_max_bps INTEGER NOT NULL DEFAULT 3500 CHECK (iv_max_bps BETWEEN iv_min_bps AND 10000),
      profit_target_bps INTEGER NOT NULL DEFAULT 5000 CHECK (profit_target_bps BETWEEN 0 AND 10000),
      rule_version TEXT NOT NULL DEFAULT 'wheel-paper-v1',
      last_request_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wheel_cycles (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      strategy TEXT NOT NULL CHECK (strategy IN ('CASH_SECURED_PUT', 'COVERED_CALL')),
      status TEXT NOT NULL CHECK (status IN ('CASH', 'PUT_OPEN', 'SHARES_HELD', 'CALL_OPEN', 'CLOSED')),
      notes TEXT CHECK (notes IS NULL OR length(notes) <= 500),
      created_at TEXT NOT NULL,
      closed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_wheel_cycles_symbol_created ON wheel_cycles(symbol, created_at DESC);

    CREATE TABLE IF NOT EXISTS wheel_legs (
      id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL REFERENCES wheel_cycles(id),
      request_id TEXT NOT NULL UNIQUE,
      strategy TEXT NOT NULL CHECK (strategy IN ('CASH_SECURED_PUT', 'COVERED_CALL')),
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      status TEXT NOT NULL CHECK (status IN ('DRAFT', 'OPEN', 'CLOSED', 'EXPIRED', 'ASSIGNED', 'CALLED_AWAY', 'CANCELLED')),
      contracts INTEGER NOT NULL CHECK (contracts BETWEEN 1 AND 100000),
      underlying_price_cents INTEGER NOT NULL CHECK (underlying_price_cents > 0),
      strike_price_cents INTEGER NOT NULL CHECK (strike_price_cents > 0),
      option_price_cents INTEGER NOT NULL CHECK (option_price_cents >= 0),
      bid_cents INTEGER NOT NULL CHECK (bid_cents >= 0),
      ask_cents INTEGER NOT NULL CHECK (ask_cents >= 0),
      limit_price_cents INTEGER NOT NULL CHECK (limit_price_cents >= 0),
      fees_cents INTEGER NOT NULL CHECK (fees_cents >= 0),
      dte INTEGER NOT NULL CHECK (dte BETWEEN 1 AND 365),
      delta_bps INTEGER NOT NULL CHECK (delta_bps BETWEEN -10000 AND 10000),
      iv_bps INTEGER NOT NULL CHECK (iv_bps BETWEEN 0 AND 10000),
      iv_percentile_bps INTEGER NOT NULL CHECK (iv_percentile_bps BETWEEN 0 AND 10000),
      market_data_at TEXT,
      event_check TEXT NOT NULL CHECK (event_check IN ('CLEAR', 'PENDING', 'PRESENT', 'NOT_APPLICABLE')),
      coverage_confirmed INTEGER NOT NULL CHECK (coverage_confirmed IN (0, 1)),
      assignment_plan_confirmed INTEGER NOT NULL CHECK (assignment_plan_confirmed IN (0, 1)),
      standard_contract_confirmed INTEGER NOT NULL CHECK (standard_contract_confirmed IN (0, 1)),
      shares_held INTEGER CHECK (shares_held IS NULL OR shares_held BETWEEN 0 AND 10000000),
      share_cost_cents INTEGER CHECK (share_cost_cents IS NULL OR share_cost_cents > 0),
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      realized_net_pnl_cents INTEGER,
      profit_target_price_cents INTEGER,
      input_snapshot_json TEXT NOT NULL CHECK (json_valid(input_snapshot_json)),
      evaluation_snapshot_json TEXT NOT NULL CHECK (json_valid(evaluation_snapshot_json)),
      rule_version TEXT NOT NULL,
      snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*')
    );
    CREATE INDEX IF NOT EXISTS idx_wheel_legs_cycle_opened ON wheel_legs(cycle_id, opened_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wheel_legs_symbol_status ON wheel_legs(symbol, status, opened_at DESC);

    CREATE TABLE IF NOT EXISTS wheel_leg_events (
      id TEXT PRIMARY KEY,
      leg_id TEXT NOT NULL REFERENCES wheel_legs(id),
      request_id TEXT NOT NULL UNIQUE,
      event TEXT NOT NULL CHECK (event IN ('CLOSED', 'EXPIRED', 'ASSIGNED', 'CALLED_AWAY', 'CANCELLED')),
      occurred_at TEXT NOT NULL,
      underlying_price_cents INTEGER CHECK (underlying_price_cents IS NULL OR underlying_price_cents > 0),
      option_price_cents INTEGER CHECK (option_price_cents IS NULL OR option_price_cents >= 0),
      fees_cents INTEGER CHECK (fees_cents IS NULL OR fees_cents >= 0),
      note TEXT CHECK (note IS NULL OR length(note) <= 500),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wheel_leg_events_leg_occurred ON wheel_leg_events(leg_id, occurred_at DESC);

    INSERT OR IGNORE INTO wheel_settings (id, updated_at) VALUES ('local', '2026-08-17T00:00:00.000Z');

    CREATE TRIGGER IF NOT EXISTS trg_wheel_leg_events_no_delete
    BEFORE DELETE ON wheel_leg_events
    BEGIN SELECT RAISE(ABORT, 'wheel leg events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_wheel_leg_events_no_update
    BEFORE UPDATE ON wheel_leg_events
    BEGIN SELECT RAISE(ABORT, 'wheel leg events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_wheel_legs_no_delete
    BEFORE DELETE ON wheel_legs
    BEGIN SELECT RAISE(ABORT, 'wheel legs are append-only'); END;
  `)
  const settingsColumns = new Set(
    (database.prepare('PRAGMA table_info(wheel_settings)').all() as unknown as Array<{ name: string }>).map(({ name }) => name),
  )
  if (!settingsColumns.has('last_request_id')) database.exec('ALTER TABLE wheel_settings ADD COLUMN last_request_id TEXT')
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(WHEEL_SCHEMA_VERSION, '2026-08-17T00:00:00.000Z')
}
