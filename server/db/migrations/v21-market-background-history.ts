import type { DatabaseSync } from 'node:sqlite'

export const MARKET_BACKGROUND_SCHEMA_VERSION = 21

/**
 * Append-only history for background readings that cannot be reconstructed later.
 *
 * SEC filings and price bars are permanently retrievable, so a question about them can
 * always be answered after the fact. CNN's Fear & Greed index publishes only the current
 * value: a day not recorded is a day gone for good. The dashboard already fetches it on
 * every build and then discards it, which means the hypothesis "F&G divergence from the
 * index marks an opportunity" is currently untestable and will stay untestable for as
 * long as nothing is written down.
 *
 * Storing it does not promote it into the signal. It remains excluded from voting for
 * the documented overlap reason — this only preserves the series so the claim can
 * eventually be examined instead of believed.
 *
 * One row per source per reading timestamp: the dashboard rebuilds far more often than
 * CNN updates, so repeated builds must not inflate the series.
 */
export function applyMarketBackgroundMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS market_background_readings (
      source TEXT NOT NULL CHECK (source IN ('CNN_FEAR_GREED')),
      reading_at TEXT NOT NULL CHECK (
        datetime(reading_at) IS NOT NULL AND length(reading_at) >= 20
        AND substr(reading_at, 11, 1) = 'T' AND substr(reading_at, -1) = 'Z'
      ),
      observed_at TEXT NOT NULL CHECK (
        datetime(observed_at) IS NOT NULL AND length(observed_at) >= 20
        AND substr(observed_at, 11, 1) = 'T' AND substr(observed_at, -1) = 'Z'
      ),
      value REAL NOT NULL CHECK (value >= 0 AND value <= 100),
      rating TEXT NOT NULL CHECK (length(rating) BETWEEN 1 AND 64),
      PRIMARY KEY (source, reading_at)
    );
    CREATE INDEX IF NOT EXISTS idx_market_background_source_reading
      ON market_background_readings(source, reading_at DESC);

    CREATE TRIGGER IF NOT EXISTS trg_market_background_no_update
    BEFORE UPDATE ON market_background_readings
    BEGIN SELECT RAISE(ABORT, 'market background readings are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_market_background_no_delete
    BEFORE DELETE ON market_background_readings
    BEGIN SELECT RAISE(ABORT, 'market background readings are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(MARKET_BACKGROUND_SCHEMA_VERSION, '2026-09-10T00:00:00.000Z')
}
