import type { DatabaseSync } from 'node:sqlite'

export const RADAR_COMMITMENT_SCHEMA_VERSION = 22

/**
 * Frozen pre-commitments and their review/exit trail.
 *
 * A rule you can edit after the position starts hurting is not a rule. The whole value
 * of writing down a thesis, an invalidation condition and an exit rule is that the
 * later self cannot quietly revise the earlier self, so `radar_commitments` rows are
 * immutable once inserted — nothing here is an UPDATE target.
 *
 * Everything that happens afterwards is therefore an appended event rather than a
 * mutated column: no `status` field to overwrite, no `exited_at` to backdate. Current
 * state is derived from the event trail, which means the history of a holding can
 * always be replayed exactly as it was lived.
 *
 * Deliberately absent: any amount, share count or account percentage. Position sizing
 * belongs to the personalization workspace; recording money here would quietly turn a
 * research ledger into a portfolio manager.
 *
 * The detector and its version are stored so that a later scorecard can separate
 * "the screen surfaced a good candidate" from "the holding protocol kept it", which
 * are different questions with different answers.
 */
export function applyRadarCommitmentMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_commitments (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      ticker TEXT NOT NULL CHECK (ticker = upper(ticker) AND length(ticker) BETWEEN 1 AND 10),
      protocol TEXT NOT NULL CHECK (protocol IN ('SWING', 'LONG')),
      detector TEXT NOT NULL CHECK (length(detector) BETWEEN 1 AND 64),
      detector_version TEXT NOT NULL CHECK (length(detector_version) BETWEEN 1 AND 64),
      committed_at TEXT NOT NULL CHECK (
        datetime(committed_at) IS NOT NULL AND length(committed_at) >= 20
        AND substr(committed_at, 11, 1) = 'T' AND substr(committed_at, -1) = 'Z'
      ),
      entry_session_date TEXT NOT NULL CHECK (date(entry_session_date) IS NOT NULL),
      entry_price REAL NOT NULL CHECK (entry_price > 0),
      thesis TEXT NOT NULL CHECK (length(trim(thesis)) BETWEEN 1 AND 4000),
      invalidation TEXT NOT NULL CHECK (length(trim(invalidation)) BETWEEN 1 AND 4000),
      exit_rule_kind TEXT NOT NULL CHECK (
        exit_rule_kind IN ('HARD_STOP_PCT', 'TRAILING_HIGH_PCT', 'BELOW_SMA', 'NONE')
      ),
      exit_rule_json TEXT NOT NULL CHECK (json_valid(exit_rule_json)),
      review_interval_days INTEGER NOT NULL CHECK (review_interval_days BETWEEN 1 AND 365),
      candidate_snapshot_json TEXT NOT NULL CHECK (json_valid(candidate_snapshot_json)),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND substr(created_at, -1) = 'Z'
      )
    );
    CREATE INDEX IF NOT EXISTS idx_radar_commitments_ticker
      ON radar_commitments(ticker, committed_at DESC);

    CREATE TABLE IF NOT EXISTS radar_commitment_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      commitment_id TEXT NOT NULL REFERENCES radar_commitments(id),
      kind TEXT NOT NULL CHECK (kind IN ('REVIEW', 'EXIT_RULE_TRIGGERED', 'CLOSED')),
      occurred_at TEXT NOT NULL CHECK (
        datetime(occurred_at) IS NOT NULL AND substr(occurred_at, -1) = 'Z'
      ),
      session_date TEXT CHECK (session_date IS NULL OR date(session_date) IS NOT NULL),
      thesis_state TEXT CHECK (thesis_state IS NULL OR thesis_state IN ('HOLDS', 'WEAKENED', 'BROKEN')),
      price REAL CHECK (price IS NULL OR price > 0),
      note TEXT CHECK (note IS NULL OR length(note) <= 4000),
      detail_json TEXT CHECK (detail_json IS NULL OR json_valid(detail_json)),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND substr(created_at, -1) = 'Z'
      ),
      -- A review states where the thesis stands; that is the point of doing one.
      CHECK (kind <> 'REVIEW' OR thesis_state IS NOT NULL)
    );
    CREATE INDEX IF NOT EXISTS idx_radar_commitment_events_commitment
      ON radar_commitment_events(commitment_id, occurred_at);
    -- One close per commitment: a holding cannot be exited twice.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_radar_commitment_events_single_close
      ON radar_commitment_events(commitment_id) WHERE kind = 'CLOSED';

    CREATE TRIGGER IF NOT EXISTS trg_radar_commitments_frozen
    BEFORE UPDATE ON radar_commitments
    BEGIN SELECT RAISE(ABORT, 'radar commitments are frozen once confirmed'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitments_no_delete
    BEFORE DELETE ON radar_commitments
    BEGIN SELECT RAISE(ABORT, 'radar commitments are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_events_no_update
    BEFORE UPDATE ON radar_commitment_events
    BEGIN SELECT RAISE(ABORT, 'radar commitment events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_events_no_delete
    BEFORE DELETE ON radar_commitment_events
    BEGIN SELECT RAISE(ABORT, 'radar commitment events are append-only'); END;
    -- Nothing may be appended to a holding that is already closed.
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_events_after_close
    BEFORE INSERT ON radar_commitment_events
    WHEN EXISTS (
      SELECT 1 FROM radar_commitment_events
      WHERE commitment_id = NEW.commitment_id AND kind = 'CLOSED'
    )
    BEGIN SELECT RAISE(ABORT, 'commitment is already closed'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_COMMITMENT_SCHEMA_VERSION, '2026-09-11T00:00:00.000Z')
}
