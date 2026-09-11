import type { DatabaseSync } from 'node:sqlite'

export const OPPORTUNITY_TREND_SCHEMA_VERSION = 18

const ISO_TIMESTAMP_CHECK = (column: string): string => `
  datetime(${column}) IS NOT NULL AND length(${column}) >= 20
  AND substr(${column}, 11, 1) = 'T' AND substr(${column}, -1) = 'Z'
  AND ${column} NOT GLOB '*[^0-9TZ:.-]*'`

/**
 * Additive, catalyst-independent ledger for daily price/volume trend shadow runs.
 * Event evidence and state history are immutable; episodes are only a current-state
 * projection over the append-only transition stream.
 */
export function applyOpportunityTrendMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS trend_universe_versions (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      symbols_json TEXT NOT NULL CHECK (json_valid(symbols_json) AND json_type(symbols_json) = 'array'),
      symbol_count INTEGER NOT NULL CHECK (
        symbol_count BETWEEN 1 AND 50 AND json_array_length(symbols_json) = symbol_count
      ),
      benchmark_symbol TEXT NOT NULL CHECK (
        benchmark_symbol = upper(benchmark_symbol) AND length(benchmark_symbol) BETWEEN 1 AND 10
      ),
      sector_benchmark_symbol TEXT CHECK (
        sector_benchmark_symbol IS NULL OR (
          sector_benchmark_symbol = upper(sector_benchmark_symbol)
          AND length(sector_benchmark_symbol) BETWEEN 1 AND 10
        )
      ),
      config_sha256 TEXT NOT NULL UNIQUE CHECK (
        length(config_sha256) = 64 AND config_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      created_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('created_at')})
    );

    CREATE TABLE IF NOT EXISTS trend_runs (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      cycle_key TEXT NOT NULL CHECK (length(cycle_key) BETWEEN 1 AND 200),
      session_date TEXT NOT NULL CHECK (date(session_date) IS NOT NULL AND length(session_date) = 10),
      universe_version_id TEXT NOT NULL REFERENCES trend_universe_versions(id),
      started_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('started_at')}),
      completed_at TEXT CHECK (completed_at IS NULL OR (${ISO_TIMESTAMP_CHECK('completed_at')})),
      status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
      error_message TEXT CHECK (error_message IS NULL OR length(error_message) BETWEEN 1 AND 300),
      observations_created INTEGER NOT NULL DEFAULT 0 CHECK (observations_created >= 0),
      transitions_created INTEGER NOT NULL DEFAULT 0 CHECK (transitions_created >= 0),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      rule_snapshot_json TEXT NOT NULL CHECK (json_valid(rule_snapshot_json)),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      input_watermark TEXT NOT NULL CHECK (length(input_watermark) BETWEEN 1 AND 200),
      UNIQUE (cycle_key, rule_version),
      UNIQUE (session_date, universe_version_id, rule_version),
      CHECK (
        (status = 'RUNNING' AND completed_at IS NULL AND error_message IS NULL)
        OR (status = 'COMPLETED' AND completed_at IS NOT NULL AND error_message IS NULL)
        OR (status = 'FAILED' AND completed_at IS NOT NULL AND error_message IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_trend_runs_status_session
      ON trend_runs(status, session_date DESC, started_at DESC);

    CREATE TABLE IF NOT EXISTS trend_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES trend_runs(id),
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      session_date TEXT NOT NULL CHECK (date(session_date) IS NOT NULL AND length(session_date) = 10),
      observed_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('observed_at')}),
      market_data_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('market_data_at')}),
      state TEXT NOT NULL CHECK (state IN ('FORMING', 'CONFIRMED', 'EXTENDED', 'FADED', 'INVALIDATED')),
      close_price REAL NOT NULL CHECK (close_price > 0),
      evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'object'),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      UNIQUE (run_id, symbol)
    );
    CREATE INDEX IF NOT EXISTS idx_trend_observations_symbol_session
      ON trend_observations(symbol, session_date DESC, id DESC);

    CREATE TABLE IF NOT EXISTS trend_episodes (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      state TEXT NOT NULL CHECK (state IN ('FORMING', 'CONFIRMED', 'EXTENDED', 'FADED', 'INVALIDATED')),
      opened_session_date TEXT NOT NULL CHECK (
        date(opened_session_date) IS NOT NULL AND length(opened_session_date) = 10
      ),
      opened_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('opened_at')}),
      updated_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('updated_at')}),
      closed_at TEXT CHECK (closed_at IS NULL OR (${ISO_TIMESTAMP_CHECK('closed_at')})),
      close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('FADED', 'INVALIDATED')),
      CHECK (
        (state IN ('FADED', 'INVALIDATED') AND closed_at IS NOT NULL AND close_reason = state)
        OR (state NOT IN ('FADED', 'INVALIDATED') AND closed_at IS NULL AND close_reason IS NULL)
      )
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_trend_episodes_one_open_cohort
      ON trend_episodes(symbol, rule_version) WHERE state NOT IN ('FADED', 'INVALIDATED');
    CREATE INDEX IF NOT EXISTS idx_trend_episodes_state_updated
      ON trend_episodes(state, updated_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS trend_state_changes (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      transition_key TEXT NOT NULL UNIQUE CHECK (length(transition_key) BETWEEN 1 AND 300),
      episode_id TEXT NOT NULL REFERENCES trend_episodes(id),
      observation_id INTEGER NOT NULL REFERENCES trend_observations(id),
      from_state TEXT CHECK (
        from_state IS NULL OR from_state IN ('FORMING', 'CONFIRMED', 'EXTENDED', 'FADED', 'INVALIDATED')
      ),
      to_state TEXT NOT NULL CHECK (to_state IN ('FORMING', 'CONFIRMED', 'EXTENDED', 'FADED', 'INVALIDATED')),
      trigger TEXT NOT NULL CHECK (length(trigger) BETWEEN 1 AND 100),
      reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
      recorded_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('recorded_at')}),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      )
    );
    CREATE INDEX IF NOT EXISTS idx_trend_state_changes_episode_recorded
      ON trend_state_changes(episode_id, recorded_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS trend_outcomes (
      episode_id TEXT NOT NULL REFERENCES trend_episodes(id),
      horizon TEXT NOT NULL CHECK (horizon IN ('5D', '20D', '60D')),
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED')),
      resolved_at TEXT CHECK (resolved_at IS NULL OR (${ISO_TIMESTAMP_CHECK('resolved_at')})),
      target_session_date TEXT CHECK (
        target_session_date IS NULL OR (date(target_session_date) IS NOT NULL AND length(target_session_date) = 10)
      ),
      stock_return_pct REAL,
      spy_return_pct REAL,
      excess_return_pct REAL,
      method_version TEXT NOT NULL CHECK (length(method_version) BETWEEN 1 AND 64),
      created_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('created_at')}),
      PRIMARY KEY (episode_id, horizon),
      CHECK (
        (status = 'PENDING' AND resolved_at IS NULL AND target_session_date IS NULL
          AND stock_return_pct IS NULL AND spy_return_pct IS NULL AND excess_return_pct IS NULL)
        OR (status = 'RESOLVED' AND resolved_at IS NOT NULL AND target_session_date IS NOT NULL
          AND stock_return_pct IS NOT NULL AND spy_return_pct IS NOT NULL AND excess_return_pct IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_trend_outcomes_status_horizon
      ON trend_outcomes(status, horizon);

    CREATE TRIGGER IF NOT EXISTS trg_trend_universe_versions_no_update
    BEFORE UPDATE ON trend_universe_versions
    BEGIN SELECT RAISE(ABORT, 'trend universe versions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_universe_versions_no_delete
    BEFORE DELETE ON trend_universe_versions
    BEGIN SELECT RAISE(ABORT, 'trend universe versions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_observations_no_update
    BEFORE UPDATE ON trend_observations
    BEGIN SELECT RAISE(ABORT, 'trend observations are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_observations_no_delete
    BEFORE DELETE ON trend_observations
    BEGIN SELECT RAISE(ABORT, 'trend observations are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_observations_run_match
    BEFORE INSERT ON trend_observations WHEN NOT EXISTS (
      SELECT 1 FROM trend_runs
      WHERE id = NEW.run_id AND status = 'RUNNING'
        AND session_date = NEW.session_date AND rule_version = NEW.rule_version
    )
    BEGIN SELECT RAISE(ABORT, 'trend observation must match an active run date and rule'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_state_changes_no_update
    BEFORE UPDATE ON trend_state_changes
    BEGIN SELECT RAISE(ABORT, 'trend state changes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_state_changes_no_delete
    BEFORE DELETE ON trend_state_changes
    BEGIN SELECT RAISE(ABORT, 'trend state changes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_state_changes_cohort_match
    BEFORE INSERT ON trend_state_changes WHEN NOT EXISTS (
      SELECT 1 FROM trend_episodes episode
      JOIN trend_observations observation ON observation.id = NEW.observation_id
      WHERE episode.id = NEW.episode_id AND episode.symbol = observation.symbol
        AND episode.rule_version = NEW.rule_version
        AND observation.rule_version = NEW.rule_version
    )
    BEGIN SELECT RAISE(ABORT, 'trend transition must match episode and observation cohort'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_outcomes_no_delete
    BEFORE DELETE ON trend_outcomes
    BEGIN SELECT RAISE(ABORT, 'trend outcomes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_outcomes_resolved_no_update
    BEFORE UPDATE ON trend_outcomes WHEN OLD.status = 'RESOLVED'
    BEGIN SELECT RAISE(ABORT, 'resolved trend outcomes are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_outcomes_pending_transition
    BEFORE UPDATE ON trend_outcomes WHEN OLD.status = 'PENDING' AND (
      NEW.episode_id IS NOT OLD.episode_id OR NEW.horizon IS NOT OLD.horizon
      OR NEW.method_version IS NOT OLD.method_version OR NEW.created_at IS NOT OLD.created_at
      OR NEW.status <> 'RESOLVED'
    )
    BEGIN SELECT RAISE(ABORT, 'pending trend outcomes only resolve once'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(OPPORTUNITY_TREND_SCHEMA_VERSION, '2026-08-21T00:00:00.000Z')
}
