import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyWheelMigration } from './migrations/v14-wheel.ts'
import { applyWheelObservationsMigration } from './migrations/v15-wheel-observations.ts'
import { applyOpportunityRadarMigration } from './migrations/v16-opportunity-radar.ts'
import { applyOpportunityFeedbackMigration } from './migrations/v17-opportunity-feedback.ts'
import { applyOpportunityTrendMigration } from './migrations/v18-opportunity-trend.ts'
import { applyTrendValidationMigration } from './migrations/v19-trend-validation.ts'
import { applySignalOutcomeBenchmarkMigration } from './migrations/v20-signal-outcome-benchmark.ts'
import { applyMarketBackgroundMigration } from './migrations/v21-market-background-history.ts'
import { applyRadarCommitmentMigration } from './migrations/v22-radar-commitments.ts'
import { applyRadarCommitmentCheckMigration } from './migrations/v23-radar-commitment-checks.ts'
import { applyRadarRankingMigration } from './migrations/v24-radar-rankings.ts'
import { applyRadarIgnoredSymbolMigration } from './migrations/v25-radar-ignored-symbols.ts'
import { applyRadarCandidateOutcomeMigration } from './migrations/v26-radar-candidate-outcomes.ts'
import { applyRadarCheckCloseMigration } from './migrations/v27-radar-check-close.ts'
import { applyRadarCompanyNameMigration } from './migrations/v28-radar-company-name.ts'
import { applyRadarSymbolNameMigration } from './migrations/v29-radar-symbol-names.ts'
import { applyRadarPositionLifecycleMigration } from './migrations/v30-radar-position-lifecycle.ts'
import { applyRadarDetectorRankingMigration } from './migrations/v31-radar-detector-rankings.ts'
import { applyRotationLedgerMigration } from './migrations/v32-rotation-ledger.ts'
import { applyDcaPlanMigration } from './migrations/v33-dca-plan.ts'

const DEFAULT_DB_PATH = fileURLToPath(new URL('../../data/signals.sqlite', import.meta.url))

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS signals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset TEXT NOT NULL,
    logged_at TEXT NOT NULL,
    market_data_at TEXT,
    market_session TEXT NOT NULL,
    direction TEXT NOT NULL,
    stage TEXT NOT NULL,
    buy_evidence INTEGER NOT NULL,
    sell_evidence INTEGER NOT NULL,
    price REAL NOT NULL,
    rule_version TEXT NOT NULL,
    votes_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_signals_asset ON signals(asset, id DESC);
  CREATE INDEX IF NOT EXISTS idx_signals_asset_rule ON signals(asset, rule_version, id DESC);

  CREATE TABLE IF NOT EXISTS signal_outcomes (
    signal_id INTEGER NOT NULL REFERENCES signals(id),
    horizon TEXT NOT NULL,
    resolved_at TEXT,
    executed_at TEXT,
    execution_price REAL,
    method_version TEXT NOT NULL DEFAULT 'first-open-hilo-v2',
    price REAL,
    return_pct REAL,
    mfe_pct REAL,
    mae_pct REAL,
    PRIMARY KEY (signal_id, horizon)
  );
  CREATE INDEX IF NOT EXISTS idx_outcomes_pending ON signal_outcomes(resolved_at);

  CREATE TABLE IF NOT EXISTS shadow_evaluations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evaluated_at TEXT NOT NULL,
    asset TEXT NOT NULL,
    legacy_direction TEXT NOT NULL,
    legacy_stage TEXT NOT NULL,
    candidate_direction TEXT NOT NULL,
    candidate_stage TEXT NOT NULL,
    evaluation_status TEXT NOT NULL,
    error_code TEXT,
    matches_legacy INTEGER NOT NULL,
    data_quality_status TEXT NOT NULL,
    confirmation_allowed INTEGER NOT NULL,
    capability_coverage TEXT NOT NULL,
    rule_validation_status TEXT NOT NULL,
    differences_json TEXT NOT NULL,
    rule_version TEXT NOT NULL,
    candidate_market_data_at TEXT,
    candidate_votes_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_shadow_asset ON shadow_evaluations(asset, id DESC);

  INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (1, '2026-07-31T00:00:00.000Z');
  INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, '2026-08-01T00:00:00.000Z');
`

export function openSignalDatabase(path: string = DEFAULT_DB_PATH): DatabaseSync {
  if (path !== ':memory:') {
    const dir = dirname(path)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(SCHEMA)
  migrateDatabase(db)
  return db
}

export function migrateDatabase(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    const columns = new Set(
      (db.prepare('PRAGMA table_info(shadow_evaluations)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (!columns.has('evaluation_status')) {
      db.exec("ALTER TABLE shadow_evaluations ADD COLUMN evaluation_status TEXT NOT NULL DEFAULT 'COMPUTED'")
    }
    if (!columns.has('error_code')) {
      db.exec('ALTER TABLE shadow_evaluations ADD COLUMN error_code TEXT')
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(3, '2026-08-01T00:00:00.000Z')
    db.exec(`
      CREATE TABLE IF NOT EXISTS shadow_scheduler_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cycle_key TEXT NOT NULL UNIQUE,
        scheduled_at TEXT NOT NULL,
        started_at TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        completed_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED')),
        skip_reason TEXT,
        error_message TEXT,
        expected_evaluations INTEGER NOT NULL CHECK (expected_evaluations >= 0),
        persisted_evaluations INTEGER NOT NULL DEFAULT 0 CHECK (persisted_evaluations >= 0),
        rule_version TEXT NOT NULL,
        input_watermark TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shadow_scheduler_runs_status_heartbeat
        ON shadow_scheduler_runs(status, heartbeat_at);

      CREATE TABLE IF NOT EXISTS shadow_scheduler_lease (
        singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
        owner_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(4, '2026-08-01T00:00:00.000Z')
    const runColumns = new Set(
      (db.prepare('PRAGMA table_info(shadow_scheduler_runs)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (!runColumns.has('owner_id')) {
      db.exec("ALTER TABLE shadow_scheduler_runs ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'legacy-unfenced'")
    }
    if (!runColumns.has('lease_generation')) {
      db.exec('ALTER TABLE shadow_scheduler_runs ADD COLUMN lease_generation INTEGER NOT NULL DEFAULT 0')
    }
    const leaseColumns = new Set(
      (db.prepare('PRAGMA table_info(shadow_scheduler_lease)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (!leaseColumns.has('generation')) {
      db.exec('ALTER TABLE shadow_scheduler_lease ADD COLUMN generation INTEGER NOT NULL DEFAULT 0')
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(5, '2026-08-01T00:00:00.000Z')
    const shadowV6Columns = new Set(
      (db.prepare('PRAGMA table_info(shadow_evaluations)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (!shadowV6Columns.has('scheduler_run_id')) {
      db.exec('ALTER TABLE shadow_evaluations ADD COLUMN scheduler_run_id INTEGER REFERENCES shadow_scheduler_runs(id)')
    }
    if (!shadowV6Columns.has('evaluation_source')) {
      db.exec("ALTER TABLE shadow_evaluations ADD COLUMN evaluation_source TEXT NOT NULL DEFAULT 'DASHBOARD'")
    }
    if (!shadowV6Columns.has('lease_generation')) {
      db.exec('ALTER TABLE shadow_evaluations ADD COLUMN lease_generation INTEGER')
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_shadow_scheduler_run_asset
      ON shadow_evaluations(scheduler_run_id, asset)
      WHERE scheduler_run_id IS NOT NULL`)
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(6, '2026-08-01T00:00:00.000Z')
    const signalColumns = new Set(
      (db.prepare('PRAGMA table_info(signals)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (signalColumns.size > 0 && !signalColumns.has('market_data_at')) {
      db.exec('ALTER TABLE signals ADD COLUMN market_data_at TEXT')
    }
    if (signalColumns.size > 0) {
      db.exec(`CREATE INDEX IF NOT EXISTS idx_signals_chart_history
        ON signals(logged_at, direction, stage, asset)`)
      db.exec(`CREATE INDEX IF NOT EXISTS idx_signals_asset_rule
        ON signals(asset, rule_version, id DESC)`)
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(7, '2026-08-02T00:00:00.000Z')
    const outcomeColumns = new Set(
      (db.prepare('PRAGMA table_info(signal_outcomes)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (outcomeColumns.size > 0 && !outcomeColumns.has('executed_at')) {
      db.exec('ALTER TABLE signal_outcomes ADD COLUMN executed_at TEXT')
    }
    if (outcomeColumns.size > 0 && !outcomeColumns.has('execution_price')) {
      db.exec('ALTER TABLE signal_outcomes ADD COLUMN execution_price REAL')
    }
    if (outcomeColumns.size > 0 && !outcomeColumns.has('method_version')) {
      db.exec('ALTER TABLE signal_outcomes ADD COLUMN method_version TEXT')
      db.exec("UPDATE signal_outcomes SET method_version = 'legacy-close-v0'")
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(8, '2026-08-03T00:00:00.000Z')
    const shadowObservationColumns = new Set(
      (db.prepare('PRAGMA table_info(shadow_evaluations)').all() as unknown as Array<{ name: string }>)
        .map((column) => column.name),
    )
    if (!shadowObservationColumns.has('candidate_market_data_at')) {
      db.exec('ALTER TABLE shadow_evaluations ADD COLUMN candidate_market_data_at TEXT')
    }
    if (!shadowObservationColumns.has('candidate_votes_json')) {
      db.exec('ALTER TABLE shadow_evaluations ADD COLUMN candidate_votes_json TEXT')
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(9, '2026-08-04T00:00:00.000Z')
    db.exec(`
      CREATE TABLE IF NOT EXISTS watchlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watchlist_items (
        watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        display_name TEXT NOT NULL,
        asset_type TEXT NOT NULL,
        is_core_asset INTEGER NOT NULL DEFAULT 0 CHECK (is_core_asset IN (0, 1)),
        is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
        sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
        capability_coverage TEXT NOT NULL,
        rule_validation_status TEXT NOT NULL,
        assessment_reasons_json TEXT NOT NULL,
        assessed_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (watchlist_id, symbol),
        UNIQUE (watchlist_id, sort_order)
      );
      CREATE INDEX IF NOT EXISTS idx_watchlist_items_order
        ON watchlist_items(watchlist_id, sort_order);

      INSERT OR IGNORE INTO watchlists (id, name, created_at)
        VALUES ('default', '我的 ETF', '2026-08-14T00:00:00.000Z');
      INSERT OR IGNORE INTO watchlist_items (
        watchlist_id, symbol, display_name, asset_type, is_core_asset, is_pinned,
        sort_order, capability_coverage, rule_validation_status,
        assessment_reasons_json, assessed_at, created_at
      ) VALUES
        ('default', 'SPY', '标普 500 ETF', 'BROAD_MARKET_ETF', 1, 1, 0, 'FULL', 'UNVALIDATED', '["核心 ETF 已实现完整分析模板"]', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('default', 'QQQ', '纳斯达克 100 ETF', 'INDEX_THEME_ETF', 1, 1, 1, 'FULL', 'UNVALIDATED', '["核心 ETF 已实现完整分析模板"]', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('default', 'SMH', '半导体 ETF', 'INDEX_THEME_ETF', 1, 1, 2, 'FULL', 'UNVALIDATED', '["核心 ETF 已实现完整分析模板"]', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(10, '2026-08-14T00:00:00.000Z')
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_profiles (
        id TEXT PRIMARY KEY CHECK (id = 'local'),
        investment_method TEXT NOT NULL CHECK (investment_method IN ('DCA', 'LONG_TERM_ADD')),
        base_contribution_cents INTEGER NOT NULL CHECK (base_contribution_cents >= 0),
        portfolio_value_cents INTEGER NOT NULL CHECK (portfolio_value_cents > 0),
        cash_limit_cents INTEGER NOT NULL CHECK (cash_limit_cents >= 0),
        risk_tolerance TEXT NOT NULL CHECK (risk_tolerance IN ('CONSERVATIVE', 'BALANCED', 'AGGRESSIVE')),
        max_single_contribution_bps INTEGER CHECK (max_single_contribution_bps BETWEEN 0 AND 10000),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_asset_preferences (
        profile_id TEXT NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
        symbol TEXT NOT NULL,
        current_position_bps INTEGER NOT NULL CHECK (current_position_bps BETWEEN 0 AND 10000),
        target_position_bps INTEGER NOT NULL CHECK (target_position_bps BETWEEN 0 AND 10000),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (profile_id, symbol)
      );

      CREATE TABLE IF NOT EXISTS action_recommendations (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        symbol TEXT NOT NULL,
        generated_at TEXT NOT NULL,
        status TEXT NOT NULL,
        action TEXT NOT NULL,
        multiplier_bps INTEGER NOT NULL CHECK (multiplier_bps IN (0, 5000, 7500, 10000, 12500)),
        recommended_amount_cents INTEGER NOT NULL CHECK (recommended_amount_cents >= 0),
        projected_position_bps INTEGER NOT NULL CHECK (projected_position_bps BETWEEN 0 AND 10000),
        reasons_json TEXT NOT NULL,
        constraints_json TEXT NOT NULL,
        tranche_plan_json TEXT NOT NULL,
        input_snapshot_json TEXT NOT NULL,
        market_snapshot_json TEXT NOT NULL,
        rule_snapshot_json TEXT NOT NULL,
        snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256) = 64)
      );
      CREATE INDEX IF NOT EXISTS idx_action_recommendations_symbol_generated
        ON action_recommendations(symbol, generated_at DESC);
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(11, '2026-08-15T00:00:00.000Z')
    db.exec(`
      CREATE TABLE IF NOT EXISTS single_stock_profiles (
        symbol TEXT PRIMARY KEY,
        primary_exchange TEXT,
        sic_code TEXT,
        sic_description TEXT,
        metadata_source TEXT NOT NULL CHECK (metadata_source = 'massive'),
        verified_at TEXT NOT NULL,
        template_version TEXT NOT NULL CHECK (template_version = 'single-stock-partial-v1')
      );
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(12, '2026-08-15T00:00:00.000Z')
    db.exec(`
      CREATE TABLE IF NOT EXISTS single_stock_research_runs (
        id TEXT PRIMARY KEY,
        cycle_key TEXT NOT NULL,
        run_date TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
        error_message TEXT,
        observations_created INTEGER NOT NULL DEFAULT 0 CHECK (observations_created >= 0),
        outcomes_resolved INTEGER NOT NULL DEFAULT 0 CHECK (outcomes_resolved >= 0),
        rule_version TEXT NOT NULL,
        method_version TEXT NOT NULL CHECK (method_version = 'close-to-close-adjusted-v1'),
        calendar_version TEXT NOT NULL,
        input_watermark TEXT NOT NULL,
        UNIQUE (run_date, rule_version),
        CHECK (
          (status = 'RUNNING' AND completed_at IS NULL AND error_message IS NULL)
          OR (status = 'COMPLETED' AND completed_at IS NOT NULL AND error_message IS NULL)
          OR (status = 'FAILED' AND completed_at IS NOT NULL AND error_message IS NOT NULL
            AND length(error_message) BETWEEN 1 AND 200)
        )
      );
      CREATE INDEX IF NOT EXISTS idx_single_stock_research_runs_status
        ON single_stock_research_runs(status, run_date DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_single_stock_research_runs_date_rule
        ON single_stock_research_runs(run_date, rule_version);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_single_stock_research_runs_cycle_rule
        ON single_stock_research_runs(cycle_key, rule_version);

      CREATE TABLE IF NOT EXISTS single_stock_research_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES single_stock_research_runs(id),
        symbol TEXT NOT NULL,
        observed_session_date TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        market_data_at TEXT NOT NULL,
        stock_close REAL NOT NULL CHECK (stock_close > 0),
        spy_close REAL NOT NULL CHECK (spy_close > 0),
        return_20d_pct REAL NOT NULL,
        spy_return_20d_pct REAL NOT NULL,
        relative_strength_20d_pct REAL NOT NULL,
        relative_volume_20d REAL NOT NULL CHECK (relative_volume_20d > 0),
        realized_volatility_20d_pct REAL NOT NULL CHECK (realized_volatility_20d_pct >= 0),
        regime_name TEXT NOT NULL CHECK (regime_name IN ('UPTREND', 'DOWNTREND', 'RANGE_BOUND', 'HIGH_VOL_RISK_OFF', 'LOW_VOL_CROWDED', 'EVENT_WINDOW', 'UNCERTAIN')),
        regime_confidence TEXT NOT NULL CHECK (regime_confidence IN ('LOW', 'MEDIUM', 'HIGH')),
        rule_version TEXT NOT NULL,
        outcome_method_version TEXT NOT NULL CHECK (outcome_method_version = 'close-to-close-adjusted-v1'),
        rule_snapshot_json TEXT NOT NULL CHECK (json_valid(rule_snapshot_json)),
        input_snapshot_json TEXT NOT NULL CHECK (json_valid(input_snapshot_json)),
        snapshot_sha256 TEXT NOT NULL CHECK (
          length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
        ),
        UNIQUE (symbol, observed_session_date, rule_version)
      );
      CREATE INDEX IF NOT EXISTS idx_single_stock_research_observations_symbol_rule
        ON single_stock_research_observations(symbol, rule_version, observed_session_date DESC);

      CREATE TABLE IF NOT EXISTS single_stock_research_outcomes (
        observation_id INTEGER NOT NULL REFERENCES single_stock_research_observations(id),
        horizon INTEGER NOT NULL CHECK (horizon IN (5, 20)),
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED')),
        resolved_at TEXT,
        resolved_session_date TEXT,
        stock_close REAL CHECK (stock_close > 0),
        spy_close REAL CHECK (spy_close > 0),
        stock_return_pct REAL,
        spy_return_pct REAL,
        excess_return_pct REAL,
        PRIMARY KEY (observation_id, horizon),
        CHECK (
          (status = 'PENDING' AND resolved_at IS NULL AND resolved_session_date IS NULL
            AND stock_close IS NULL AND spy_close IS NULL AND stock_return_pct IS NULL
            AND spy_return_pct IS NULL AND excess_return_pct IS NULL)
          OR
          (status = 'RESOLVED' AND resolved_at IS NOT NULL AND resolved_session_date IS NOT NULL
            AND stock_close IS NOT NULL AND spy_close IS NOT NULL AND stock_return_pct IS NOT NULL
            AND spy_return_pct IS NOT NULL AND excess_return_pct IS NOT NULL)
        )
      );
      CREATE INDEX IF NOT EXISTS idx_single_stock_research_outcomes_pending
        ON single_stock_research_outcomes(status, horizon);

      CREATE TRIGGER IF NOT EXISTS trg_single_stock_research_observations_no_update
      BEFORE UPDATE ON single_stock_research_observations
      BEGIN
        SELECT RAISE(ABORT, 'single-stock research observations are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS trg_single_stock_research_observations_run_match
      BEFORE INSERT ON single_stock_research_observations
      WHEN NOT EXISTS (
        SELECT 1 FROM single_stock_research_runs
        WHERE id = NEW.run_id AND status = 'RUNNING'
          AND rule_version = NEW.rule_version AND run_date = NEW.observed_session_date
      )
      BEGIN
        SELECT RAISE(ABORT, 'research observation must match an active run date and rule');
      END;
      CREATE TRIGGER IF NOT EXISTS trg_single_stock_research_observations_no_delete
      BEFORE DELETE ON single_stock_research_observations
      BEGIN
        SELECT RAISE(ABORT, 'single-stock research observations are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS trg_single_stock_research_outcomes_no_delete
      BEFORE DELETE ON single_stock_research_outcomes
      BEGIN
        SELECT RAISE(ABORT, 'single-stock research outcomes are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS trg_single_stock_research_outcomes_resolved_no_update
      BEFORE UPDATE ON single_stock_research_outcomes WHEN OLD.status = 'RESOLVED'
      BEGIN
        SELECT RAISE(ABORT, 'resolved single-stock research outcomes are immutable');
      END;
    `)
    repairEarlySingleStockResearchV13(db)
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(13, '2026-08-15T00:00:00.000Z')
    applyWheelMigration(db)
    applyWheelObservationsMigration(db)
    applyOpportunityRadarMigration(db)
    applyOpportunityFeedbackMigration(db)
    applyOpportunityTrendMigration(db)
    applyTrendValidationMigration(db)
    applySignalOutcomeBenchmarkMigration(db)
    applyMarketBackgroundMigration(db)
    applyRadarCommitmentMigration(db)
    applyRadarCommitmentCheckMigration(db)
    applyRadarRankingMigration(db)
    applyRadarIgnoredSymbolMigration(db)
    applyRadarCandidateOutcomeMigration(db)
    applyRadarCheckCloseMigration(db)
    applyRadarCompanyNameMigration(db)
    applyRadarSymbolNameMigration(db)
    applyRadarPositionLifecycleMigration(db)
    applyRadarDetectorRankingMigration(db)
    applyRotationLedgerMigration(db)
    applyDcaPlanMigration(db)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * Repairs the early M6 v13 draft that could be opened locally before Gate 1 was
 * complete. The version remains 13 because that draft was never a released
 * migration; rows are copied in dependency order inside migrateDatabase's
 * existing transaction.
 */
function repairEarlySingleStockResearchV13(db: DatabaseSync): void {
  const runSql = db.prepare(`SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'single_stock_research_runs'`).get()?.sql
  const observationSql = db.prepare(`SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'single_stock_research_observations'`).get()?.sql
  if (typeof runSql !== 'string' || typeof observationSql !== 'string') return
  const requiresRepair = runSql.includes('cycle_key TEXT NOT NULL UNIQUE')
    || !runSql.includes("status = 'RUNNING' AND completed_at IS NULL")
    || !observationSql.includes("snapshot_sha256 NOT GLOB '*[^0-9a-f]*'")
  if (!requiresRepair) return

  db.exec(`
    DROP TRIGGER IF EXISTS trg_single_stock_research_observations_no_update;
    DROP TRIGGER IF EXISTS trg_single_stock_research_observations_no_delete;
    DROP TRIGGER IF EXISTS trg_single_stock_research_observations_run_match;
    DROP TRIGGER IF EXISTS trg_single_stock_research_outcomes_no_delete;
    DROP TRIGGER IF EXISTS trg_single_stock_research_outcomes_resolved_no_update;
    DROP INDEX IF EXISTS idx_single_stock_research_runs_status;
    DROP INDEX IF EXISTS idx_single_stock_research_runs_date_rule;
    DROP INDEX IF EXISTS idx_single_stock_research_runs_cycle_rule;
    DROP INDEX IF EXISTS idx_single_stock_research_observations_symbol_rule;
    DROP INDEX IF EXISTS idx_single_stock_research_outcomes_pending;

    ALTER TABLE single_stock_research_outcomes RENAME TO single_stock_research_outcomes_early_v13;
    ALTER TABLE single_stock_research_observations RENAME TO single_stock_research_observations_early_v13;
    ALTER TABLE single_stock_research_runs RENAME TO single_stock_research_runs_early_v13;

    CREATE TABLE single_stock_research_runs (
      id TEXT PRIMARY KEY,
      cycle_key TEXT NOT NULL,
      run_date TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
      error_message TEXT,
      observations_created INTEGER NOT NULL DEFAULT 0 CHECK (observations_created >= 0),
      outcomes_resolved INTEGER NOT NULL DEFAULT 0 CHECK (outcomes_resolved >= 0),
      rule_version TEXT NOT NULL,
      method_version TEXT NOT NULL CHECK (method_version = 'close-to-close-adjusted-v1'),
      calendar_version TEXT NOT NULL,
      input_watermark TEXT NOT NULL,
      UNIQUE (run_date, rule_version),
      CHECK (
        (status = 'RUNNING' AND completed_at IS NULL AND error_message IS NULL)
        OR (status = 'COMPLETED' AND completed_at IS NOT NULL AND error_message IS NULL)
        OR (status = 'FAILED' AND completed_at IS NOT NULL AND error_message IS NOT NULL
          AND length(error_message) BETWEEN 1 AND 200)
      )
    );
    CREATE TABLE single_stock_research_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES single_stock_research_runs(id),
      symbol TEXT NOT NULL,
      observed_session_date TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      market_data_at TEXT NOT NULL,
      stock_close REAL NOT NULL CHECK (stock_close > 0),
      spy_close REAL NOT NULL CHECK (spy_close > 0),
      return_20d_pct REAL NOT NULL,
      spy_return_20d_pct REAL NOT NULL,
      relative_strength_20d_pct REAL NOT NULL,
      relative_volume_20d REAL NOT NULL CHECK (relative_volume_20d > 0),
      realized_volatility_20d_pct REAL NOT NULL CHECK (realized_volatility_20d_pct >= 0),
      regime_name TEXT NOT NULL CHECK (regime_name IN ('UPTREND', 'DOWNTREND', 'RANGE_BOUND', 'HIGH_VOL_RISK_OFF', 'LOW_VOL_CROWDED', 'EVENT_WINDOW', 'UNCERTAIN')),
      regime_confidence TEXT NOT NULL CHECK (regime_confidence IN ('LOW', 'MEDIUM', 'HIGH')),
      rule_version TEXT NOT NULL,
      outcome_method_version TEXT NOT NULL CHECK (outcome_method_version = 'close-to-close-adjusted-v1'),
      rule_snapshot_json TEXT NOT NULL CHECK (json_valid(rule_snapshot_json)),
      input_snapshot_json TEXT NOT NULL CHECK (json_valid(input_snapshot_json)),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      UNIQUE (symbol, observed_session_date, rule_version)
    );
    CREATE TABLE single_stock_research_outcomes (
      observation_id INTEGER NOT NULL REFERENCES single_stock_research_observations(id),
      horizon INTEGER NOT NULL CHECK (horizon IN (5, 20)),
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED')),
      resolved_at TEXT,
      resolved_session_date TEXT,
      stock_close REAL CHECK (stock_close > 0),
      spy_close REAL CHECK (spy_close > 0),
      stock_return_pct REAL,
      spy_return_pct REAL,
      excess_return_pct REAL,
      PRIMARY KEY (observation_id, horizon),
      CHECK (
        (status = 'PENDING' AND resolved_at IS NULL AND resolved_session_date IS NULL
          AND stock_close IS NULL AND spy_close IS NULL AND stock_return_pct IS NULL
          AND spy_return_pct IS NULL AND excess_return_pct IS NULL)
        OR
        (status = 'RESOLVED' AND resolved_at IS NOT NULL AND resolved_session_date IS NOT NULL
          AND stock_close IS NOT NULL AND spy_close IS NOT NULL AND stock_return_pct IS NOT NULL
          AND spy_return_pct IS NOT NULL AND excess_return_pct IS NOT NULL)
      )
    );

    INSERT INTO single_stock_research_runs SELECT * FROM single_stock_research_runs_early_v13;
    INSERT INTO single_stock_research_observations SELECT * FROM single_stock_research_observations_early_v13;
    INSERT INTO single_stock_research_outcomes SELECT * FROM single_stock_research_outcomes_early_v13;

    DROP TABLE single_stock_research_outcomes_early_v13;
    DROP TABLE single_stock_research_observations_early_v13;
    DROP TABLE single_stock_research_runs_early_v13;

    CREATE INDEX idx_single_stock_research_runs_status
      ON single_stock_research_runs(status, run_date DESC);
    CREATE UNIQUE INDEX idx_single_stock_research_runs_date_rule
      ON single_stock_research_runs(run_date, rule_version);
    CREATE UNIQUE INDEX idx_single_stock_research_runs_cycle_rule
      ON single_stock_research_runs(cycle_key, rule_version);
    CREATE INDEX idx_single_stock_research_observations_symbol_rule
      ON single_stock_research_observations(symbol, rule_version, observed_session_date DESC);
    CREATE INDEX idx_single_stock_research_outcomes_pending
      ON single_stock_research_outcomes(status, horizon);

    CREATE TRIGGER trg_single_stock_research_observations_no_update
    BEFORE UPDATE ON single_stock_research_observations
    BEGIN SELECT RAISE(ABORT, 'single-stock research observations are append-only'); END;
    CREATE TRIGGER trg_single_stock_research_observations_no_delete
    BEFORE DELETE ON single_stock_research_observations
    BEGIN SELECT RAISE(ABORT, 'single-stock research observations are append-only'); END;
    CREATE TRIGGER trg_single_stock_research_observations_run_match
    BEFORE INSERT ON single_stock_research_observations
    WHEN NOT EXISTS (
      SELECT 1 FROM single_stock_research_runs
      WHERE id = NEW.run_id AND status = 'RUNNING'
        AND rule_version = NEW.rule_version AND run_date = NEW.observed_session_date
    )
    BEGIN SELECT RAISE(ABORT, 'research observation must match an active run date and rule'); END;
    CREATE TRIGGER trg_single_stock_research_outcomes_no_delete
    BEFORE DELETE ON single_stock_research_outcomes
    BEGIN SELECT RAISE(ABORT, 'single-stock research outcomes are append-only'); END;
    CREATE TRIGGER trg_single_stock_research_outcomes_resolved_no_update
    BEFORE UPDATE ON single_stock_research_outcomes WHEN OLD.status = 'RESOLVED'
    BEGIN SELECT RAISE(ABORT, 'resolved single-stock research outcomes are immutable'); END;
  `)
}

let sharedInstance: DatabaseSync | undefined

export function getSignalDatabase(): DatabaseSync {
  sharedInstance ??= openSignalDatabase()
  return sharedInstance
}
