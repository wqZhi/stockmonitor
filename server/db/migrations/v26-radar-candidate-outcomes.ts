import type { DatabaseSync } from 'node:sqlite'

export const RADAR_CANDIDATE_OUTCOME_SCHEMA_VERSION = 26

/**
 * Forward returns for every candidate ever ranked, and the two baselines they must beat.
 *
 * This is the only path by which `rank-v1` stops being UNVALIDATED. A backtest cannot
 * supply it: the delisted names are gone from the provider's asset universe entirely, so
 * any historical run is survivorship-biased in the direction that flatters momentum.
 *
 * Rows cover the whole scored set, not the displayed top 25, because two different
 * questions need separating and only the full set answers them:
 *
 *   top-25 vs all-scored median  →  does the ordering add anything?
 *   all-scored vs SPY            →  do the gates add anything?
 *
 * SPY alone is the weaker of the two and is stored for continuity with the rest of the
 * repository, not as the headline. CLAUDE.md is explicit that on high-beta names a
 * "vs SPY" number mostly reports beta; the ranking's own claim is only tested against
 * the pool it ranked.
 *
 * A row is created PENDING the day the candidate is ranked and resolves exactly once,
 * all columns together. Nothing may rewrite a resolved outcome — the whole point is that
 * a disappointing result cannot later be re-derived under a kinder method.
 */
export function applyRadarCandidateOutcomeMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_candidate_outcomes (
      session_date TEXT NOT NULL,
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      horizon TEXT NOT NULL CHECK (horizon IN ('5D', '20D', '60D', '120D')),
      rank INTEGER NOT NULL CHECK (rank >= 1),
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED', 'UNRESOLVABLE')),
      resolved_at TEXT CHECK (resolved_at IS NULL OR (
        datetime(resolved_at) IS NOT NULL AND substr(resolved_at, -1) = 'Z'
      )),
      target_session_date TEXT CHECK (
        target_session_date IS NULL OR date(target_session_date) IS NOT NULL
      ),
      entry_price REAL CHECK (entry_price IS NULL OR entry_price > 0),
      exit_price REAL CHECK (exit_price IS NULL OR exit_price > 0),
      return_pct REAL,
      spy_return_pct REAL,
      /** Median return of every scored candidate from the same session and horizon. */
      pool_median_return_pct REAL,
      /** return_pct - pool_median_return_pct: what the ordering itself was worth. */
      excess_vs_pool_pct REAL,
      /** Highest close between entry and target; a right-tail product lives here. */
      max_return_pct REAL,
      /** Lowest close between entry and target; what holding it would have required. */
      min_return_pct REAL,
      unresolvable_reason TEXT CHECK (
        unresolvable_reason IS NULL OR length(trim(unresolvable_reason)) BETWEEN 1 AND 500
      ),
      method_version TEXT NOT NULL CHECK (length(method_version) BETWEEN 1 AND 64),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND substr(created_at, -1) = 'Z'
      ),
      PRIMARY KEY (session_date, symbol, horizon),
      -- 结算要么全字段写入，要么一个都不写。半条结算比没有结算更糟：
      -- 它会被聚合成一个看起来有样本的数字。
      CHECK (
        (status = 'PENDING' AND resolved_at IS NULL AND return_pct IS NULL
          AND unresolvable_reason IS NULL)
        OR (status = 'RESOLVED' AND resolved_at IS NOT NULL AND target_session_date IS NOT NULL
          AND entry_price IS NOT NULL AND exit_price IS NOT NULL AND return_pct IS NOT NULL
          AND max_return_pct IS NOT NULL AND min_return_pct IS NOT NULL
          AND unresolvable_reason IS NULL)
        OR (status = 'UNRESOLVABLE' AND resolved_at IS NOT NULL AND return_pct IS NULL
          AND unresolvable_reason IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_radar_candidate_outcomes_pending
      ON radar_candidate_outcomes(status, horizon, session_date);
    CREATE INDEX IF NOT EXISTS idx_radar_candidate_outcomes_symbol
      ON radar_candidate_outcomes(symbol, session_date);

    CREATE TRIGGER IF NOT EXISTS trg_radar_candidate_outcomes_no_delete
    BEFORE DELETE ON radar_candidate_outcomes
    BEGIN SELECT RAISE(ABORT, 'radar candidate outcomes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_candidate_outcomes_settled_no_update
    BEFORE UPDATE ON radar_candidate_outcomes WHEN OLD.status <> 'PENDING'
    BEGIN SELECT RAISE(ABORT, 'settled radar candidate outcomes are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_radar_candidate_outcomes_settle_once
    BEFORE UPDATE ON radar_candidate_outcomes WHEN OLD.status = 'PENDING' AND (
      NEW.session_date IS NOT OLD.session_date OR NEW.symbol IS NOT OLD.symbol
      OR NEW.horizon IS NOT OLD.horizon OR NEW.rank IS NOT OLD.rank
      OR NEW.method_version IS NOT OLD.method_version OR NEW.created_at IS NOT OLD.created_at
      OR NEW.status = 'PENDING'
    )
    BEGIN SELECT RAISE(ABORT, 'pending radar candidate outcomes only settle once'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_CANDIDATE_OUTCOME_SCHEMA_VERSION, '2026-09-15T00:00:00.000Z')
}
