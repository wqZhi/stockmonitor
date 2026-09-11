import type { DatabaseSync } from 'node:sqlite'

export const WHEEL_OBSERVATIONS_SCHEMA_VERSION = 15

export function applyWheelObservationsMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS wheel_leg_observations (
      id TEXT PRIMARY KEY,
      leg_id TEXT NOT NULL REFERENCES wheel_legs(id),
      request_id TEXT NOT NULL UNIQUE,
      observed_at TEXT NOT NULL,
      market_data_at TEXT NOT NULL,
      underlying_price_cents INTEGER NOT NULL CHECK (underlying_price_cents BETWEEN 1 AND 1000000000),
      option_mark_price_cents INTEGER CHECK (option_mark_price_cents IS NULL OR option_mark_price_cents BETWEEN 0 AND 1000000000),
      dte_remaining INTEGER CHECK (dte_remaining IS NULL OR dte_remaining BETWEEN 0 AND 365),
      estimated_close_fees_cents INTEGER CHECK (estimated_close_fees_cents IS NULL OR estimated_close_fees_cents BETWEEN 0 AND 1000000000),
      underlying_source TEXT CHECK (underlying_source IS NULL OR underlying_source IN ('MANUAL', 'ALPACA_INDICATIVE')),
      discipline_status TEXT CHECK (discipline_status IS NULL OR discipline_status IN ('ON_PLAN', 'DEVIATED', 'REVIEW_NEEDED')),
      note TEXT CHECK (note IS NULL OR length(note) <= 500),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      metrics_json TEXT NOT NULL CHECK (json_valid(metrics_json)),
      flags_json TEXT NOT NULL CHECK (json_valid(flags_json)),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wheel_leg_observations_leg_observed
      ON wheel_leg_observations(leg_id, observed_at DESC, id DESC);

    CREATE TRIGGER IF NOT EXISTS trg_wheel_leg_observations_open_leg
    BEFORE INSERT ON wheel_leg_observations
    WHEN NOT EXISTS (
      SELECT 1 FROM wheel_legs WHERE id = NEW.leg_id AND status = 'OPEN'
    )
    BEGIN SELECT RAISE(ABORT, 'wheel observations require an OPEN leg'); END;

    CREATE TRIGGER IF NOT EXISTS trg_wheel_leg_observations_no_update
    BEFORE UPDATE ON wheel_leg_observations
    BEGIN SELECT RAISE(ABORT, 'wheel observations are append-only'); END;

    CREATE TRIGGER IF NOT EXISTS trg_wheel_leg_observations_no_delete
    BEFORE DELETE ON wheel_leg_observations
    BEGIN SELECT RAISE(ABORT, 'wheel observations are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(WHEEL_OBSERVATIONS_SCHEMA_VERSION, '2026-08-19T00:00:00.000Z')
}
