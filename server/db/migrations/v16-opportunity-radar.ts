import type { DatabaseSync } from 'node:sqlite'

export const OPPORTUNITY_RADAR_SCHEMA_VERSION = 16

/**
 * The first opportunity-radar ledger is deliberately additive.  Nothing in
 * this migration alters the signal, watchlist, personalization, or Wheel
 * tables; the worker can therefore be enabled and disabled independently.
 */
export function applyOpportunityRadarMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS catalyst_ingestion_runs (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      source TEXT NOT NULL CHECK (source IN ('SEC')),
      checkpoint_before TEXT NOT NULL CHECK (length(checkpoint_before) BETWEEN 1 AND 500),
      checkpoint_after TEXT CHECK (checkpoint_after IS NULL OR length(checkpoint_after) BETWEEN 1 AND 500),
      started_at TEXT NOT NULL CHECK (
        datetime(started_at) IS NOT NULL AND length(started_at) >= 20
        AND substr(started_at, 11, 1) = 'T' AND substr(started_at, -1) = 'Z'
        AND started_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      completed_at TEXT CHECK (
        completed_at IS NULL OR (
          datetime(completed_at) IS NOT NULL AND length(completed_at) >= 20
          AND substr(completed_at, 11, 1) = 'T' AND substr(completed_at, -1) = 'Z'
          AND completed_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
      items_seen INTEGER NOT NULL DEFAULT 0 CHECK (items_seen >= 0),
      items_fetched INTEGER NOT NULL DEFAULT 0 CHECK (items_fetched >= 0),
      items_failed INTEGER NOT NULL DEFAULT 0 CHECK (items_failed >= 0),
      error_summary TEXT CHECK (error_summary IS NULL OR length(error_summary) BETWEEN 1 AND 500),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND length(created_at) >= 20
        AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'
        AND created_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      UNIQUE (source, checkpoint_before),
      CHECK (
        (status = 'RUNNING' AND completed_at IS NULL AND checkpoint_after IS NULL AND error_summary IS NULL)
        OR (status = 'COMPLETED' AND completed_at IS NOT NULL AND checkpoint_after IS NOT NULL AND error_summary IS NULL)
        OR (status = 'FAILED' AND completed_at IS NOT NULL AND error_summary IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_catalyst_ingestion_runs_source_status
      ON catalyst_ingestion_runs(source, status, completed_at DESC);

    CREATE TABLE IF NOT EXISTS catalyst_source_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL CHECK (source IN ('SEC')),
      accession TEXT NOT NULL CHECK (length(accession) BETWEEN 1 AND 80),
      cik TEXT NOT NULL CHECK (length(cik) BETWEEN 1 AND 10 AND cik NOT GLOB '*[^0-9]*'),
      ticker TEXT CHECK (ticker IS NULL OR (ticker = upper(ticker) AND length(ticker) BETWEEN 1 AND 10)),
      form TEXT NOT NULL CHECK (form IN ('8-K', '6-K')),
      accepted_at TEXT NOT NULL CHECK (
        datetime(accepted_at) IS NOT NULL AND length(accepted_at) >= 20
        AND substr(accepted_at, 11, 1) = 'T' AND substr(accepted_at, -1) = 'Z'
        AND accepted_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      observed_at TEXT NOT NULL CHECK (
        datetime(observed_at) IS NOT NULL AND length(observed_at) >= 20
        AND substr(observed_at, 11, 1) = 'T' AND substr(observed_at, -1) = 'Z'
        AND observed_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      filing_url TEXT NOT NULL CHECK (filing_url LIKE 'https://www.sec.gov/%'),
      exhibit_url TEXT CHECK (exhibit_url IS NULL OR exhibit_url LIKE 'https://www.sec.gov/%'),
      content_hash TEXT CHECK (
        content_hash IS NULL OR (length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9a-f]*')
      ),
      fetch_status TEXT NOT NULL CHECK (fetch_status IN ('DISCOVERED', 'FETCHED', 'FAILED', 'SKIPPED')),
      fetched_at TEXT CHECK (
        fetched_at IS NULL OR (
          datetime(fetched_at) IS NOT NULL AND length(fetched_at) >= 20
          AND substr(fetched_at, 11, 1) = 'T' AND substr(fetched_at, -1) = 'Z'
          AND fetched_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      fetch_error TEXT CHECK (fetch_error IS NULL OR length(fetch_error) BETWEEN 1 AND 500),
      metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND length(created_at) >= 20
        AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'
        AND created_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      UNIQUE (source, accession),
      CHECK ((fetch_status = 'FAILED' AND fetch_error IS NOT NULL) OR fetch_status <> 'FAILED')
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_catalyst_source_items_content_hash
      ON catalyst_source_items(content_hash) WHERE content_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_catalyst_source_items_observed
      ON catalyst_source_items(observed_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS catalyst_events (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      source_item_id INTEGER NOT NULL REFERENCES catalyst_source_items(id),
      event_type TEXT NOT NULL CHECK (event_type IN ('CLINICAL_TOPLINE')),
      facts_json TEXT NOT NULL CHECK (json_valid(facts_json)),
      evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
      extraction_status TEXT NOT NULL CHECK (
        extraction_status IN ('PENDING', 'VERIFIED', 'INCOMPLETE', 'DISQUALIFIED', 'ERROR')
      ),
      direction TEXT NOT NULL CHECK (direction IN ('POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN')),
      materiality TEXT NOT NULL CHECK (materiality IN ('HIGH', 'MEDIUM', 'LOW', 'UNKNOWN')),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      rule_snapshot_json TEXT NOT NULL CHECK (json_valid(rule_snapshot_json)),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      extracted_at TEXT NOT NULL CHECK (
        datetime(extracted_at) IS NOT NULL AND length(extracted_at) >= 20
        AND substr(extracted_at, 11, 1) = 'T' AND substr(extracted_at, -1) = 'Z'
        AND extracted_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND length(created_at) >= 20
        AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'
        AND created_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      UNIQUE (source_item_id, event_type)
    );
    CREATE INDEX IF NOT EXISTS idx_catalyst_events_status
      ON catalyst_events(extraction_status, extracted_at DESC);

    CREATE TABLE IF NOT EXISTS opportunities (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      event_id TEXT NOT NULL UNIQUE REFERENCES catalyst_events(id),
      ticker TEXT NOT NULL CHECK (ticker = upper(ticker) AND length(ticker) BETWEEN 1 AND 10),
      issuer TEXT NOT NULL CHECK (length(issuer) BETWEEN 1 AND 300),
      lifecycle TEXT NOT NULL CHECK (
        lifecycle IN ('INGESTED', 'DUPLICATE', 'REJECTED', 'VERIFIED', 'INCOMPLETE',
          'DISQUALIFIED', 'QUALIFIED', 'ACTIVE', 'CLOSED')
      ),
      market_state TEXT NOT NULL CHECK (
        market_state IN ('PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING')
      ),
      extension_state TEXT NOT NULL CHECK (
        extension_state IN ('UNKNOWN', 'NOT_EXTENDED', 'MOVING', 'EXTENDED', 'FADED')
      ),
      close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('EXPIRED', 'INVALIDATED')),
      reference_price REAL CHECK (reference_price IS NULL OR reference_price > 0),
      reference_price_at TEXT CHECK (
        reference_price_at IS NULL OR (
          datetime(reference_price_at) IS NOT NULL AND length(reference_price_at) >= 20
          AND substr(reference_price_at, 11, 1) = 'T' AND substr(reference_price_at, -1) = 'Z'
          AND reference_price_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      opened_at TEXT NOT NULL CHECK (
        datetime(opened_at) IS NOT NULL AND length(opened_at) >= 20
        AND substr(opened_at, 11, 1) = 'T' AND substr(opened_at, -1) = 'Z'
        AND opened_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      updated_at TEXT NOT NULL CHECK (
        datetime(updated_at) IS NOT NULL AND length(updated_at) >= 20
        AND substr(updated_at, 11, 1) = 'T' AND substr(updated_at, -1) = 'Z'
        AND updated_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      expires_at TEXT CHECK (
        expires_at IS NULL OR (
          datetime(expires_at) IS NOT NULL AND length(expires_at) >= 20
          AND substr(expires_at, 11, 1) = 'T' AND substr(expires_at, -1) = 'Z'
          AND expires_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND length(created_at) >= 20
        AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'
        AND created_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      CHECK ((lifecycle = 'CLOSED' AND close_reason IS NOT NULL) OR (lifecycle <> 'CLOSED' AND close_reason IS NULL)),
      CHECK ((reference_price IS NULL AND reference_price_at IS NULL) OR (reference_price IS NOT NULL AND reference_price_at IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_opportunities_lifecycle_updated
      ON opportunities(lifecycle, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_opportunities_ticker_updated
      ON opportunities(ticker, updated_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS opportunity_state_changes (
      id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id),
      transition_key TEXT NOT NULL UNIQUE CHECK (length(transition_key) BETWEEN 1 AND 300),
      from_lifecycle TEXT CHECK (from_lifecycle IS NULL OR from_lifecycle IN (
        'INGESTED', 'DUPLICATE', 'REJECTED', 'VERIFIED', 'INCOMPLETE', 'DISQUALIFIED', 'QUALIFIED', 'ACTIVE', 'CLOSED'
      )),
      to_lifecycle TEXT NOT NULL CHECK (to_lifecycle IN (
        'INGESTED', 'DUPLICATE', 'REJECTED', 'VERIFIED', 'INCOMPLETE', 'DISQUALIFIED', 'QUALIFIED', 'ACTIVE', 'CLOSED'
      )),
      from_market_state TEXT CHECK (from_market_state IS NULL OR from_market_state IN (
        'PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING'
      )),
      to_market_state TEXT NOT NULL CHECK (to_market_state IN (
        'PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING'
      )),
      from_extension_state TEXT CHECK (from_extension_state IS NULL OR from_extension_state IN (
        'UNKNOWN', 'NOT_EXTENDED', 'MOVING', 'EXTENDED', 'FADED'
      )),
      to_extension_state TEXT NOT NULL CHECK (to_extension_state IN (
        'UNKNOWN', 'NOT_EXTENDED', 'MOVING', 'EXTENDED', 'FADED'
      )),
      close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('EXPIRED', 'INVALIDATED')),
      trigger TEXT NOT NULL CHECK (length(trigger) BETWEEN 1 AND 100),
      reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
      market_data_at TEXT CHECK (
        market_data_at IS NULL OR (
          datetime(market_data_at) IS NOT NULL AND length(market_data_at) >= 20
          AND substr(market_data_at, 11, 1) = 'T' AND substr(market_data_at, -1) = 'Z'
          AND market_data_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      recorded_at TEXT NOT NULL CHECK (
        datetime(recorded_at) IS NOT NULL AND length(recorded_at) >= 20
        AND substr(recorded_at, 11, 1) = 'T' AND substr(recorded_at, -1) = 'Z'
        AND recorded_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 64),
      snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
      snapshot_sha256 TEXT NOT NULL CHECK (
        length(snapshot_sha256) = 64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
      CHECK ((to_lifecycle = 'CLOSED' AND close_reason IS NOT NULL) OR (to_lifecycle <> 'CLOSED' AND close_reason IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_opportunity_state_changes_opportunity_recorded
      ON opportunity_state_changes(opportunity_id, recorded_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS opportunity_outcomes (
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id),
      horizon TEXT NOT NULL CHECK (horizon IN ('1H', 'CLOSE', '1D', '5D')),
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'RESOLVED')),
      resolved_at TEXT CHECK (
        resolved_at IS NULL OR (
          datetime(resolved_at) IS NOT NULL AND length(resolved_at) >= 20
          AND substr(resolved_at, 11, 1) = 'T' AND substr(resolved_at, -1) = 'Z'
          AND resolved_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      target_data_at TEXT CHECK (
        target_data_at IS NULL OR (
          datetime(target_data_at) IS NOT NULL AND length(target_data_at) >= 20
          AND substr(target_data_at, 11, 1) = 'T' AND substr(target_data_at, -1) = 'Z'
          AND target_data_at NOT GLOB '*[^0-9TZ:.-]*'
        )
      ),
      return_pct REAL,
      spy_adjusted_return_pct REAL,
      method_version TEXT NOT NULL CHECK (length(method_version) BETWEEN 1 AND 64),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND length(created_at) >= 20
        AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'
        AND created_at NOT GLOB '*[^0-9TZ:.-]*'
      ),
      PRIMARY KEY (opportunity_id, horizon),
      CHECK (
        (status = 'PENDING' AND resolved_at IS NULL AND target_data_at IS NULL
          AND return_pct IS NULL AND spy_adjusted_return_pct IS NULL)
        OR (status = 'RESOLVED' AND resolved_at IS NOT NULL AND target_data_at IS NOT NULL
          AND return_pct IS NOT NULL AND spy_adjusted_return_pct IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_opportunity_outcomes_status
      ON opportunity_outcomes(status, horizon);

    CREATE TRIGGER IF NOT EXISTS trg_catalyst_events_no_update
    BEFORE UPDATE ON catalyst_events
    BEGIN SELECT RAISE(ABORT, 'catalyst events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_catalyst_events_no_delete
    BEFORE DELETE ON catalyst_events
    BEGIN SELECT RAISE(ABORT, 'catalyst events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_state_changes_no_update
    BEFORE UPDATE ON opportunity_state_changes
    BEGIN SELECT RAISE(ABORT, 'opportunity state changes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_state_changes_no_delete
    BEFORE DELETE ON opportunity_state_changes
    BEGIN SELECT RAISE(ABORT, 'opportunity state changes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_outcomes_no_delete
    BEFORE DELETE ON opportunity_outcomes
    BEGIN SELECT RAISE(ABORT, 'opportunity outcomes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_outcomes_resolved_no_update
    BEFORE UPDATE ON opportunity_outcomes WHEN OLD.status = 'RESOLVED'
    BEGIN SELECT RAISE(ABORT, 'resolved opportunity outcomes are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_outcomes_pending_transition
    BEFORE UPDATE ON opportunity_outcomes WHEN OLD.status = 'PENDING' AND (
      NEW.opportunity_id <> OLD.opportunity_id OR NEW.horizon <> OLD.horizon
      OR NEW.created_at <> OLD.created_at OR NEW.method_version <> OLD.method_version
      OR NEW.status <> 'RESOLVED'
    )
    BEGIN SELECT RAISE(ABORT, 'pending opportunity outcomes only resolve once'); END;
  `)
  ensureFetchedAtColumn(database)
  ensureOpportunityCloseReasonColumns(database)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(OPPORTUNITY_RADAR_SCHEMA_VERSION, '2026-08-20T00:00:00.000Z')
}

/** Keep the migration additive for the short-lived pre-fetched_at v16 draft. */
function ensureFetchedAtColumn(database: DatabaseSync): void {
  const columns = database.prepare('PRAGMA table_info(catalyst_source_items)').all() as unknown as Array<{ name: string }>
  if (columns.some((column) => column.name === 'fetched_at')) return
  database.exec(`ALTER TABLE catalyst_source_items ADD COLUMN fetched_at TEXT CHECK (
    fetched_at IS NULL OR (
      datetime(fetched_at) IS NOT NULL AND length(fetched_at) >= 20
      AND substr(fetched_at, 11, 1) = 'T' AND substr(fetched_at, -1) = 'Z'
      AND fetched_at NOT GLOB '*[^0-9TZ:.-]*'
    )
  )`)
}

/** Keep the migration additive for the short-lived pre-close_reason v16 draft. */
function ensureOpportunityCloseReasonColumns(database: DatabaseSync): void {
  const opportunityColumns = database.prepare('PRAGMA table_info(opportunities)')
    .all() as unknown as Array<{ name: string }>
  if (opportunityColumns.length > 0 && !opportunityColumns.some((column) => column.name === 'close_reason')) {
    database.exec(`ALTER TABLE opportunities
      ADD COLUMN close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('EXPIRED', 'INVALIDATED'))`)
  }

  const stateChangeColumns = database.prepare('PRAGMA table_info(opportunity_state_changes)')
    .all() as unknown as Array<{ name: string }>
  if (stateChangeColumns.length > 0 && !stateChangeColumns.some((column) => column.name === 'close_reason')) {
    database.exec(`ALTER TABLE opportunity_state_changes
      ADD COLUMN close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('EXPIRED', 'INVALIDATED'))`)
  }
}
