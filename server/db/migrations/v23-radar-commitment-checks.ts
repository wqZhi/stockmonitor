import type { DatabaseSync } from 'node:sqlite'

export const RADAR_COMMITMENT_CHECK_SCHEMA_VERSION = 23

/**
 * One row per exit-rule evaluation, so an unrun check never looks like a passed one.
 *
 * Without this table a commitment whose price history was missing renders exactly like
 * a commitment whose stop simply had not been hit: nothing on the card either way. That
 * is the failure this project forbids — the rule quietly stops guarding while the page
 * continues to look healthy. Recording every evaluation, including the ones that could
 * not be completed, lets the card state which of the two it is.
 *
 * Checks are appended rather than replaced. A run that finds no bars and a later run the
 * same day that does must both be visible; the newest evaluation supersedes by time, not
 * by overwriting the earlier admission of missing data.
 */
export function applyRadarCommitmentCheckMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_commitment_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      commitment_id TEXT NOT NULL REFERENCES radar_commitments(id),
      session_date TEXT NOT NULL CHECK (date(session_date) IS NOT NULL),
      status TEXT NOT NULL CHECK (status IN ('TRIGGERED', 'NOT_TRIGGERED', 'INSUFFICIENT_DATA')),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
      rule_kind TEXT NOT NULL CHECK (
        rule_kind IN ('HARD_STOP_PCT', 'TRAILING_HIGH_PCT', 'BELOW_SMA', 'NONE')
      ),
      evaluated_at TEXT NOT NULL CHECK (
        datetime(evaluated_at) IS NOT NULL AND substr(evaluated_at, -1) = 'Z'
      )
    );
    CREATE INDEX IF NOT EXISTS idx_radar_commitment_checks_latest
      ON radar_commitment_checks(commitment_id, evaluated_at DESC);

    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_checks_no_update
    BEFORE UPDATE ON radar_commitment_checks
    BEGIN SELECT RAISE(ABORT, 'radar commitment checks are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_checks_no_delete
    BEFORE DELETE ON radar_commitment_checks
    BEGIN SELECT RAISE(ABORT, 'radar commitment checks are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_COMMITMENT_CHECK_SCHEMA_VERSION, '2026-09-11T00:00:00.000Z')
}
