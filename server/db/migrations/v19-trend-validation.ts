import type { DatabaseSync } from 'node:sqlite'

export const TREND_VALIDATION_SCHEMA_VERSION = 19

const ISO_TIMESTAMP_CHECK = (column: string): string => `
  datetime(${column}) IS NOT NULL AND length(${column}) >= 20
  AND substr(${column}, 11, 1) = 'T' AND substr(${column}, -1) = 'Z'
  AND ${column} NOT GLOB '*[^0-9TZ:.-]*'`

/**
 * Forward-only validation ledger for fixed-cohort Trend and naive-baseline
 * replays. This remains separate from the v18 product ledger so validation
 * evidence can be discarded or retained without changing product history.
 */
export function applyTrendValidationMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS trend_validation_runs (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      replay_key TEXT NOT NULL UNIQUE CHECK (length(replay_key) BETWEEN 1 AND 300),
      cohort_version TEXT NOT NULL CHECK (length(cohort_version) BETWEEN 1 AND 64),
      universe_version_id TEXT NOT NULL REFERENCES trend_universe_versions(id),
      start_session_date TEXT NOT NULL CHECK (
        date(start_session_date) IS NOT NULL AND length(start_session_date) = 10
      ),
      end_session_date TEXT NOT NULL CHECK (
        date(end_session_date) IS NOT NULL AND length(end_session_date) = 10
      ),
      started_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('started_at')}),
      completed_at TEXT CHECK (completed_at IS NULL OR (${ISO_TIMESTAMP_CHECK('completed_at')})),
      status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
      error_message TEXT CHECK (error_message IS NULL OR length(error_message) BETWEEN 1 AND 500),
      sessions_requested INTEGER NOT NULL CHECK (sessions_requested > 0),
      sessions_completed INTEGER NOT NULL DEFAULT 0 CHECK (
        sessions_completed >= 0 AND sessions_completed <= sessions_requested
      ),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      baseline_version TEXT NOT NULL CHECK (length(baseline_version) BETWEEN 1 AND 64),
      outcome_method_version TEXT NOT NULL CHECK (length(outcome_method_version) BETWEEN 1 AND 64),
      calendar_version TEXT NOT NULL CHECK (length(calendar_version) BETWEEN 1 AND 64),
      config_json TEXT NOT NULL CHECK (json_valid(config_json) AND json_type(config_json) = 'object'),
      config_sha256 TEXT NOT NULL CHECK (
        length(config_sha256) = 64 AND config_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      input_watermark TEXT NOT NULL CHECK (length(input_watermark) BETWEEN 1 AND 300),
      CHECK (start_session_date <= end_session_date),
      CHECK (
        (status = 'RUNNING' AND completed_at IS NULL AND error_message IS NULL)
        OR (status = 'COMPLETED' AND completed_at IS NOT NULL AND error_message IS NULL
          AND sessions_completed = sessions_requested)
        OR (status = 'FAILED' AND completed_at IS NOT NULL AND error_message IS NOT NULL)
      ),
      UNIQUE (
        cohort_version, universe_version_id, start_session_date, end_session_date,
        rule_version, baseline_version, outcome_method_version
      )
    );
    CREATE INDEX IF NOT EXISTS idx_trend_validation_runs_status_started
      ON trend_validation_runs(status, started_at DESC);

    CREATE TABLE IF NOT EXISTS trend_baseline_episodes (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      episode_key TEXT NOT NULL UNIQUE CHECK (length(episode_key) BETWEEN 1 AND 300),
      validation_run_id TEXT NOT NULL REFERENCES trend_validation_runs(id),
      cohort_version TEXT NOT NULL CHECK (length(cohort_version) BETWEEN 1 AND 64),
      baseline TEXT NOT NULL CHECK (
        baseline IN ('CLOSE_ABOVE_SMA20', 'POSITIVE_RS20_VS_SPY')
      ),
      baseline_version TEXT NOT NULL CHECK (length(baseline_version) BETWEEN 1 AND 64),
      symbol TEXT NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      opened_session_date TEXT NOT NULL CHECK (
        date(opened_session_date) IS NOT NULL AND length(opened_session_date) = 10
      ),
      opened_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('opened_at')}),
      stock_entry_close REAL NOT NULL CHECK (stock_entry_close > 0),
      spy_entry_close REAL NOT NULL CHECK (spy_entry_close > 0),
      evidence_json TEXT NOT NULL CHECK (
        json_valid(evidence_json) AND json_type(evidence_json) = 'object'
      ),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      UNIQUE (cohort_version, baseline, baseline_version, symbol, opened_session_date)
    );
    CREATE INDEX IF NOT EXISTS idx_trend_baseline_episodes_cohort_opened
      ON trend_baseline_episodes(cohort_version, baseline, opened_session_date, symbol);

    CREATE TABLE IF NOT EXISTS trend_baseline_outcomes (
      episode_id TEXT NOT NULL REFERENCES trend_baseline_episodes(id),
      horizon TEXT NOT NULL CHECK (horizon IN ('5D', '20D', '60D')),
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED')),
      resolved_at TEXT CHECK (resolved_at IS NULL OR (${ISO_TIMESTAMP_CHECK('resolved_at')})),
      target_session_date TEXT CHECK (
        target_session_date IS NULL OR (
          date(target_session_date) IS NOT NULL AND length(target_session_date) = 10
        )
      ),
      stock_close REAL CHECK (stock_close IS NULL OR stock_close > 0),
      spy_close REAL CHECK (spy_close IS NULL OR spy_close > 0),
      stock_return_pct REAL,
      spy_return_pct REAL,
      excess_return_pct REAL,
      method_version TEXT NOT NULL CHECK (length(method_version) BETWEEN 1 AND 64),
      created_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('created_at')}),
      PRIMARY KEY (episode_id, horizon),
      CHECK (
        (status = 'PENDING' AND resolved_at IS NULL AND target_session_date IS NULL
          AND stock_close IS NULL AND spy_close IS NULL AND stock_return_pct IS NULL
          AND spy_return_pct IS NULL AND excess_return_pct IS NULL)
        OR (status = 'RESOLVED' AND resolved_at IS NOT NULL AND target_session_date IS NOT NULL
          AND stock_close IS NOT NULL AND spy_close IS NOT NULL AND stock_return_pct IS NOT NULL
          AND spy_return_pct IS NOT NULL AND excess_return_pct IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_trend_baseline_outcomes_status_horizon
      ON trend_baseline_outcomes(status, horizon);

    CREATE TABLE IF NOT EXISTS trend_validation_reports (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      report_key TEXT NOT NULL UNIQUE CHECK (length(report_key) BETWEEN 1 AND 300),
      validation_run_id TEXT NOT NULL REFERENCES trend_validation_runs(id),
      status TEXT NOT NULL CHECK (status IN ('READY', 'INSUFFICIENT_SAMPLE', 'DEGRADED')),
      generated_at TEXT NOT NULL CHECK (${ISO_TIMESTAMP_CHECK('generated_at')}),
      minimum_sessions INTEGER NOT NULL CHECK (minimum_sessions > 0),
      observed_sessions INTEGER NOT NULL CHECK (observed_sessions >= 0),
      report_json TEXT NOT NULL CHECK (json_valid(report_json) AND json_type(report_json) = 'object'),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      )
    );
    CREATE INDEX IF NOT EXISTS idx_trend_validation_reports_run_generated
      ON trend_validation_reports(validation_run_id, generated_at DESC);

    DROP TRIGGER IF EXISTS trg_trend_validation_runs_terminal_no_update;
    DROP TRIGGER IF EXISTS trg_trend_validation_runs_only_terminate;
    DROP TRIGGER IF EXISTS trg_trend_validation_runs_failed_reclaim;

    CREATE TRIGGER IF NOT EXISTS trg_trend_validation_runs_no_delete
    BEFORE DELETE ON trend_validation_runs
    BEGIN SELECT RAISE(ABORT, 'trend validation runs are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_validation_runs_terminal_no_update
    BEFORE UPDATE ON trend_validation_runs WHEN OLD.status = 'COMPLETED'
    BEGIN SELECT RAISE(ABORT, 'completed trend validation runs are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_validation_runs_only_terminate
    BEFORE UPDATE ON trend_validation_runs WHEN OLD.status = 'RUNNING' AND (
      NEW.id IS NOT OLD.id OR NEW.replay_key IS NOT OLD.replay_key
      OR NEW.cohort_version IS NOT OLD.cohort_version
      OR NEW.universe_version_id IS NOT OLD.universe_version_id
      OR NEW.start_session_date IS NOT OLD.start_session_date
      OR NEW.end_session_date IS NOT OLD.end_session_date
      OR NEW.started_at IS NOT OLD.started_at
      OR NEW.sessions_requested IS NOT OLD.sessions_requested
      OR NEW.rule_version IS NOT OLD.rule_version
      OR NEW.baseline_version IS NOT OLD.baseline_version
      OR NEW.outcome_method_version IS NOT OLD.outcome_method_version
      OR NEW.calendar_version IS NOT OLD.calendar_version
      OR NEW.config_json IS NOT OLD.config_json
      OR NEW.config_sha256 IS NOT OLD.config_sha256
      OR NEW.input_watermark IS NOT OLD.input_watermark
      OR NEW.status NOT IN ('COMPLETED', 'FAILED')
    )
    BEGIN SELECT RAISE(ABORT, 'running trend validation runs only terminate once'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_validation_runs_failed_reclaim
    BEFORE UPDATE ON trend_validation_runs WHEN OLD.status = 'FAILED' AND (
      NEW.id IS NOT OLD.id OR NEW.replay_key IS NOT OLD.replay_key
      OR NEW.cohort_version IS NOT OLD.cohort_version
      OR NEW.universe_version_id IS NOT OLD.universe_version_id
      OR NEW.start_session_date IS NOT OLD.start_session_date
      OR NEW.end_session_date IS NOT OLD.end_session_date
      OR NEW.sessions_requested IS NOT OLD.sessions_requested
      OR NEW.rule_version IS NOT OLD.rule_version
      OR NEW.baseline_version IS NOT OLD.baseline_version
      OR NEW.outcome_method_version IS NOT OLD.outcome_method_version
      OR NEW.calendar_version IS NOT OLD.calendar_version
      OR NEW.config_json IS NOT OLD.config_json
      OR NEW.config_sha256 IS NOT OLD.config_sha256
      OR NEW.input_watermark IS NOT OLD.input_watermark
      OR NEW.status <> 'RUNNING' OR NEW.completed_at IS NOT NULL
      OR NEW.error_message IS NOT NULL OR NEW.sessions_completed <> 0
    )
    BEGIN SELECT RAISE(ABORT, 'trend validation run reclaim cannot change cohort or config'); END;

    CREATE TRIGGER IF NOT EXISTS trg_trend_baseline_episodes_no_update
    BEFORE UPDATE ON trend_baseline_episodes
    BEGIN SELECT RAISE(ABORT, 'trend baseline episodes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_baseline_episodes_no_delete
    BEFORE DELETE ON trend_baseline_episodes
    BEGIN SELECT RAISE(ABORT, 'trend baseline episodes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_baseline_episodes_run_match
    BEFORE INSERT ON trend_baseline_episodes WHEN NOT EXISTS (
      SELECT 1 FROM trend_validation_runs
      WHERE id = NEW.validation_run_id AND status = 'RUNNING'
        AND cohort_version = NEW.cohort_version
        AND baseline_version = NEW.baseline_version
        AND NEW.opened_session_date BETWEEN start_session_date AND end_session_date
    )
    BEGIN SELECT RAISE(ABORT, 'trend baseline episode must match validation run cohort'); END;

    CREATE TRIGGER IF NOT EXISTS trg_trend_baseline_outcomes_no_delete
    BEFORE DELETE ON trend_baseline_outcomes
    BEGIN SELECT RAISE(ABORT, 'trend baseline outcomes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_baseline_outcomes_resolved_no_update
    BEFORE UPDATE ON trend_baseline_outcomes WHEN OLD.status = 'RESOLVED'
    BEGIN SELECT RAISE(ABORT, 'resolved trend baseline outcomes are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_baseline_outcomes_pending_transition
    BEFORE UPDATE ON trend_baseline_outcomes WHEN OLD.status = 'PENDING' AND (
      NEW.episode_id IS NOT OLD.episode_id OR NEW.horizon IS NOT OLD.horizon
      OR NEW.method_version IS NOT OLD.method_version OR NEW.created_at IS NOT OLD.created_at
      OR NEW.status <> 'RESOLVED'
    )
    BEGIN SELECT RAISE(ABORT, 'pending trend baseline outcomes only resolve once'); END;

    CREATE TRIGGER IF NOT EXISTS trg_trend_validation_reports_no_update
    BEFORE UPDATE ON trend_validation_reports
    BEGIN SELECT RAISE(ABORT, 'trend validation reports are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_trend_validation_reports_no_delete
    BEFORE DELETE ON trend_validation_reports
    BEGIN SELECT RAISE(ABORT, 'trend validation reports are append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(TREND_VALIDATION_SCHEMA_VERSION, '2026-08-25T00:00:00.000Z')
}
