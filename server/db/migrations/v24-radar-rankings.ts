import type { DatabaseSync } from 'node:sqlite'

export const RADAR_RANKING_SCHEMA_VERSION = 24

/**
 * One row per ranked symbol per session, plus one row per run.
 *
 * Rank alone answers almost nothing. "MU is #4" is not actionable; "MU entered three
 * days ago and moved #11 → #4" says whether the thing is strengthening or fading, which
 * is the question the reader actually has. Neither can be computed from today's prices,
 * so the ranking has to be written down daily to become answerable at all.
 *
 * This is also the forward sample the detector needs. Every candidate recorded here can
 * later be joined to its own outcome, which is the only way `rank-v1` ever stops being
 * UNVALIDATED — a backtest cannot supply it because the delisted names are gone from the
 * provider's universe entirely.
 *
 * Exclusions are stored alongside the scores, not discarded. A name missing from the list
 * because its data was broken looks identical to one that simply ranked low, and the page
 * must be able to show what was filtered and why.
 */
export function applyRadarRankingMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_ranking_runs (
      session_date TEXT PRIMARY KEY CHECK (date(session_date) IS NOT NULL),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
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
      )
    );

    CREATE TABLE IF NOT EXISTS radar_rankings (
      session_date TEXT NOT NULL REFERENCES radar_ranking_runs(session_date),
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      rank INTEGER NOT NULL CHECK (rank >= 1),
      score REAL NOT NULL,
      momentum_12_1 REAL NOT NULL,
      return_63 REAL NOT NULL,
      annual_volatility REAL NOT NULL CHECK (annual_volatility > 0),
      distance_to_sma REAL NOT NULL,
      return_ex_top_days REAL NOT NULL,
      adv_usd REAL NOT NULL CHECK (adv_usd >= 0),
      close_price REAL NOT NULL CHECK (close_price > 0),
      PRIMARY KEY (session_date, symbol)
    );
    CREATE INDEX IF NOT EXISTS idx_radar_rankings_symbol
      ON radar_rankings(symbol, session_date DESC);
    CREATE INDEX IF NOT EXISTS idx_radar_rankings_session_rank
      ON radar_rankings(session_date, rank);

    CREATE TRIGGER IF NOT EXISTS trg_radar_ranking_runs_no_update
    BEFORE UPDATE ON radar_ranking_runs
    BEGIN SELECT RAISE(ABORT, 'radar ranking runs are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_ranking_runs_no_delete
    BEFORE DELETE ON radar_ranking_runs
    BEGIN SELECT RAISE(ABORT, 'radar ranking runs are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_rankings_no_update
    BEFORE UPDATE ON radar_rankings
    BEGIN SELECT RAISE(ABORT, 'radar rankings are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_rankings_no_delete
    BEFORE DELETE ON radar_rankings
    BEGIN SELECT RAISE(ABORT, 'radar rankings are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_RANKING_SCHEMA_VERSION, '2026-09-11T00:00:00.000Z')
}
