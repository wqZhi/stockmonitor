import type { DatabaseSync } from 'node:sqlite'

export const RADAR_DETECTOR_RANKING_SCHEMA_VERSION = 31

/**
 * Rule-version-keyed ranking tables, so more than one detector can record the same session.
 *
 * `radar_ranking_runs` keys on `session_date` alone, which was right when `rank-v1` was the
 * only detector and is now the blocker: a second ruleset cannot record 2026-09-16 without
 * colliding. A primary key cannot be widened additively, and recreating an append-only
 * ledger is what this project forbids — so new detectors get tables that carry the rule
 * version in the key from the start.
 *
 * `rank-v1` deliberately stays on the old tables. Moving it would mean either copying rows
 * (they are append-only) or reading both anyway; leaving it produces one bounded seam —
 * exactly one detector reads from the old tables — instead of a seam per detector forever.
 * Every subsequent detector, including the third, uses only these.
 *
 * Outcomes are not duplicated here yet. A detector starting today has no matured horizon
 * for at least five sessions and no meaningful one for twenty, so the forward ledger can
 * follow once there is something for it to settle.
 */
export function applyRadarDetectorRankingMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_detector_runs (
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      session_date TEXT NOT NULL CHECK (date(session_date) IS NOT NULL),
      rules_hash TEXT NOT NULL CHECK (length(rules_hash) = 64 AND rules_hash NOT GLOB '*[^0-9a-f]*'),
      universe_size INTEGER NOT NULL CHECK (universe_size >= 0),
      liquid_size INTEGER NOT NULL CHECK (liquid_size >= 0),
      scored_size INTEGER NOT NULL CHECK (scored_size >= 0),
      exclusion_counts_json TEXT NOT NULL CHECK (json_valid(exclusion_counts_json)),
      market_data_at TEXT NOT NULL CHECK (
        datetime(market_data_at) IS NOT NULL AND substr(market_data_at, -1) = 'Z'
      ),
      completed_at TEXT NOT NULL CHECK (
        datetime(completed_at) IS NOT NULL AND substr(completed_at, -1) = 'Z'
      ),
      PRIMARY KEY (rule_version, session_date)
    );

    CREATE TABLE IF NOT EXISTS radar_detector_rankings (
      rule_version TEXT NOT NULL,
      session_date TEXT NOT NULL,
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      rank INTEGER NOT NULL CHECK (rank >= 1),
      score REAL NOT NULL,
      close_price REAL NOT NULL CHECK (close_price > 0),
      company_name TEXT CHECK (company_name IS NULL OR length(company_name) <= 200),
      /**
       * Detector-specific readings, as a flat object of name → number.
       *
       * Columns would have to be the union of every detector's factors, and each new
       * detector would widen the table for all of them. The page renders whatever keys
       * are present, so a detector's readings stay its own business.
       */
      readings_json TEXT NOT NULL CHECK (json_valid(readings_json)),
      PRIMARY KEY (rule_version, session_date, symbol)
    );
    CREATE INDEX IF NOT EXISTS idx_radar_detector_rankings_symbol
      ON radar_detector_rankings(rule_version, symbol, session_date DESC);
    CREATE INDEX IF NOT EXISTS idx_radar_detector_rankings_rank
      ON radar_detector_rankings(rule_version, session_date, rank);

    CREATE TRIGGER IF NOT EXISTS trg_radar_detector_runs_no_update
    BEFORE UPDATE ON radar_detector_runs
    BEGIN SELECT RAISE(ABORT, 'radar detector runs are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_detector_runs_no_delete
    BEFORE DELETE ON radar_detector_runs
    BEGIN SELECT RAISE(ABORT, 'radar detector runs are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_detector_rankings_no_update
    BEFORE UPDATE ON radar_detector_rankings
    BEGIN SELECT RAISE(ABORT, 'radar detector rankings are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_detector_rankings_no_delete
    BEFORE DELETE ON radar_detector_rankings
    BEGIN SELECT RAISE(ABORT, 'radar detector rankings are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_DETECTOR_RANKING_SCHEMA_VERSION, '2026-09-15T00:00:00.000Z')
}
