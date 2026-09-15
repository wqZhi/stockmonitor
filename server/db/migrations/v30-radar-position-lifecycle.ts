import type { DatabaseSync } from 'node:sqlite'

export const RADAR_POSITION_LIFECYCLE_SCHEMA_VERSION = 30

/**
 * The two lifecycle nodes the product definition names and the ledger was missing:
 * adding to a position, and a thesis that strengthened rather than merely held.
 *
 * Both are additive because the existing CHECK constraints cannot be widened — SQLite
 * only alters a column's CHECK by recreating the table, and recreating an append-only
 * ledger is exactly what this project forbids.
 *
 * `thesis_direction` sits beside `thesis_state` rather than replacing it. The old column
 * has three values and a constraint requiring one on every review, so new rows write both
 * and the four-valued column is authoritative. The distinction matters for the behaviour
 * the definition asks for: "if the logic keeps strengthening, help the user hold on" needs
 * to tell a drawdown under a strengthening thesis apart from one under a flat thesis, and
 * collapsing both into HOLDS makes that impossible.
 *
 * Adds get their own table rather than a new `kind`, and they deliberately carry **no
 * amount**. Position sizing belongs to the personalization workspace; what the radar can
 * honestly record is the decision and the price at which it was taken, which is also what
 * a later scorecard needs in order to ask whether adding on strength worked out.
 */
export function applyRadarPositionLifecycleMigration(database: DatabaseSync): void {
  const columns = database.prepare("SELECT name FROM pragma_table_info('radar_commitment_events')")
    .all() as unknown as readonly { readonly name: string }[]
  if (!columns.some((column) => column.name === 'thesis_direction')) {
    database.exec(`
      ALTER TABLE radar_commitment_events
      ADD COLUMN thesis_direction TEXT CHECK (
        thesis_direction IS NULL
        OR thesis_direction IN ('STRENGTHENED', 'UNCHANGED', 'WEAKENED', 'BROKEN')
      );
    `)
  }

  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_commitment_adds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      commitment_id TEXT NOT NULL REFERENCES radar_commitments(id),
      session_date TEXT NOT NULL CHECK (date(session_date) IS NOT NULL),
      price REAL NOT NULL CHECK (price > 0),
      /** Why the thesis justified adding. Free text, never machine-scored. */
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 4000),
      occurred_at TEXT NOT NULL CHECK (
        datetime(occurred_at) IS NOT NULL AND substr(occurred_at, -1) = 'Z'
      ),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND substr(created_at, -1) = 'Z'
      )
    );
    CREATE INDEX IF NOT EXISTS idx_radar_commitment_adds_commitment
      ON radar_commitment_adds(commitment_id, occurred_at);

    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_adds_no_update
    BEFORE UPDATE ON radar_commitment_adds
    BEGIN SELECT RAISE(ABORT, 'radar commitment adds are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_adds_no_delete
    BEFORE DELETE ON radar_commitment_adds
    BEGIN SELECT RAISE(ABORT, 'radar commitment adds are append-only'); END;
    -- 已平仓的承诺不能再加仓
    CREATE TRIGGER IF NOT EXISTS trg_radar_commitment_adds_after_close
    BEFORE INSERT ON radar_commitment_adds
    WHEN EXISTS (
      SELECT 1 FROM radar_commitment_events
      WHERE commitment_id = NEW.commitment_id AND kind = 'CLOSED'
    )
    BEGIN SELECT RAISE(ABORT, 'commitment is already closed'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_POSITION_LIFECYCLE_SCHEMA_VERSION, '2026-09-15T00:00:00.000Z')
}
