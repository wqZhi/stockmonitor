import type { DatabaseSync } from 'node:sqlite'

export type CatalystSource = 'SEC'
export type CatalystForm = '8-K' | '6-K'
export type SourceItemFetchStatus = 'DISCOVERED' | 'FETCHED' | 'FAILED' | 'SKIPPED'
export type IngestionRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED'
export type IngestionRunStartState = 'ACTIVE' | 'ALREADY_ACTIVE' | 'ALREADY_COMPLETED'
export type CatalystEventType = 'CLINICAL_TOPLINE'
export type CatalystExtractionStatus = 'PENDING' | 'VERIFIED' | 'INCOMPLETE' | 'DISQUALIFIED' | 'ERROR'
export type CatalystDirection = 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN'
export type CatalystMateriality = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN'
export type OpportunityLifecycle =
  | 'INGESTED' | 'DUPLICATE' | 'REJECTED' | 'VERIFIED' | 'INCOMPLETE'
  | 'DISQUALIFIED' | 'QUALIFIED' | 'ACTIVE' | 'CLOSED'
export type OpportunityMarketState =
  | 'PENDING_DATA' | 'DELAYED' | 'UNCONFIRMED' | 'CONFIRMING' | 'CONFIRMED' | 'DIVERGING'
export type OpportunityExtensionState = 'UNKNOWN' | 'NOT_EXTENDED' | 'MOVING' | 'EXTENDED' | 'FADED'
export type OpportunityCloseReason = 'EXPIRED' | 'INVALIDATED'
export type OpportunityOutcomeHorizon = '1H' | 'CLOSE' | '1D' | '5D'
export type OpportunityOutcomeStatus = 'PENDING' | 'RESOLVED'
export type OpportunityFeedbackRating = 'USEFUL' | 'NOISY' | 'MISLEADING'

export interface OpportunityReadRecord extends Opportunity {
  readonly source: CatalystSource
  readonly accession: string
  readonly form: CatalystForm
  readonly acceptedAt: string
  readonly observedAt: string
  readonly filingUrl: string
  readonly exhibitUrl: string | null
  readonly factsJson: string
  readonly evidenceJson: string
  readonly extractionStatus: CatalystExtractionStatus
  readonly direction: CatalystDirection
  readonly materiality: CatalystMateriality
  readonly ruleVersion: string
  readonly latestMarketSnapshotJson: string | null
  readonly latestMarketDataAt: string | null
}

export interface OpportunityReadCursor {
  readonly updatedAt: string
  readonly id: string
}

export interface OpportunityReadQuery {
  readonly lifecycle: OpportunityLifecycle
  readonly marketState?: OpportunityMarketState
  readonly limit: number
  readonly before?: OpportunityReadCursor
}

export interface OpportunityRadarStatusRecord {
  readonly activeCount: number
  readonly closedCount: number
  readonly feedbackUsefulCount: number
  readonly feedbackNoisyCount: number
  readonly feedbackMisleadingCount: number
  readonly outcomePendingCount: number
  readonly outcomeResolvedCount: number
  readonly delayedCount: number
  readonly missingMarketDataCount: number
  readonly latestSecPollAt: string | null
  readonly latestSecPollStatus: IngestionRunStatus | null
  readonly lastSuccessAt: string | null
  readonly lastFailureAt: string | null
  readonly lastFailureError: string | null
  readonly marketDataAt: string | null
}

export interface AppendOpportunityFeedbackInput {
  readonly requestId: string
  readonly opportunityId: string
  readonly rating: OpportunityFeedbackRating
  readonly createdAt: string
}

export interface OpportunityFeedback extends AppendOpportunityFeedbackInput {}

export interface StartIngestionRunInput {
  readonly id: string
  readonly source: CatalystSource
  readonly checkpoint: string
  readonly startedAt: string
}

export interface CompleteIngestionRunInput {
  readonly id: string
  readonly completedAt: string
  readonly checkpointAfter: string
  readonly itemsSeen: number
  readonly itemsFetched: number
  readonly itemsFailed: number
}

export interface IngestionRun {
  readonly id: string
  readonly source: CatalystSource
  readonly checkpointBefore: string
  readonly checkpointAfter: string | null
  readonly startedAt: string
  readonly completedAt: string | null
  readonly status: IngestionRunStatus
  readonly itemsSeen: number
  readonly itemsFetched: number
  readonly itemsFailed: number
  readonly errorSummary: string | null
  readonly createdAt: string
}

export interface IngestionRunStart {
  readonly state: IngestionRunStartState
  readonly run: IngestionRun
}

export interface AppendSourceItemInput {
  readonly source: CatalystSource
  readonly accession: string
  readonly cik: string
  readonly ticker: string | null
  readonly form: CatalystForm
  readonly acceptedAt: string
  readonly observedAt: string
  readonly filingUrl: string
  readonly exhibitUrl: string | null
  readonly contentHash: string | null
  readonly fetchStatus: SourceItemFetchStatus
  readonly fetchError?: string | null
  readonly metadataJson: string
  readonly createdAt: string
}

export interface CatalystSourceItem extends AppendSourceItemInput {
  readonly id: number
  readonly fetchedAt: string | null
  readonly fetchError: string | null
}

export interface MarkSourceItemFetchedInput {
  readonly id: number
  readonly contentHash: string
  readonly fetchedAt: string
}

export interface AppendCatalystEventInput {
  readonly id: string
  readonly sourceItemId: number
  readonly eventType: CatalystEventType
  readonly factsJson: string
  readonly evidenceJson: string
  readonly extractionStatus: CatalystExtractionStatus
  readonly direction: CatalystDirection
  readonly materiality: CatalystMateriality
  readonly ruleVersion: string
  readonly ruleSnapshotJson: string
  readonly snapshotSha256: string
  readonly extractedAt: string
  readonly createdAt: string
}

export interface CatalystEvent extends AppendCatalystEventInput {}

export interface CreateOpportunityInput {
  readonly id: string
  readonly eventId: string
  readonly ticker: string
  readonly issuer: string
  readonly lifecycle: OpportunityLifecycle
  readonly marketState: OpportunityMarketState
  readonly extensionState: OpportunityExtensionState
  readonly closeReason?: OpportunityCloseReason | null
  readonly referencePrice: number | null
  readonly referencePriceAt: string | null
  readonly openedAt: string
  readonly updatedAt: string
  readonly expiresAt: string | null
  readonly createdAt?: string
}

export interface Opportunity extends CreateOpportunityInput {
  readonly closeReason: OpportunityCloseReason | null
  readonly createdAt: string
}

export interface OpportunityMarketTarget extends Opportunity {
  readonly eventAcceptedAt: string
  readonly eventObservedAt: string
}

export interface SetOpportunityReferencePriceInput {
  readonly opportunityId: string
  readonly referencePrice: number
  readonly referencePriceAt: string
  readonly recordedAt: string
}

export interface AppendOpportunityStateChangeInput {
  readonly id: string
  readonly opportunityId: string
  readonly transitionKey: string
  readonly fromLifecycle: OpportunityLifecycle | null
  readonly toLifecycle: OpportunityLifecycle
  readonly fromMarketState: OpportunityMarketState | null
  readonly toMarketState: OpportunityMarketState
  readonly fromExtensionState: OpportunityExtensionState | null
  readonly toExtensionState: OpportunityExtensionState
  readonly trigger: string
  readonly reason: string
  readonly marketDataAt: string | null
  readonly recordedAt: string
  readonly ruleVersion: string
  readonly snapshotJson: string
  readonly snapshotSha256: string
  readonly closeReason?: OpportunityCloseReason | null
}

export interface OpportunityStateChange extends AppendOpportunityStateChangeInput {
  readonly closeReason: OpportunityCloseReason | null
}

export interface AppendOpportunityOutcomeInput {
  readonly opportunityId: string
  readonly horizon: OpportunityOutcomeHorizon
  readonly status?: 'PENDING'
  readonly methodVersion: string
  readonly createdAt: string
}

export interface OpportunityOutcome extends Omit<AppendOpportunityOutcomeInput, 'status'> {
  readonly status: OpportunityOutcomeStatus
  readonly resolvedAt: string | null
  readonly targetDataAt: string | null
  readonly returnPct: number | null
  readonly spyAdjustedReturnPct: number | null
}

export interface ResolveOpportunityOutcomeInput {
  readonly opportunityId: string
  readonly horizon: OpportunityOutcomeHorizon
  readonly resolvedAt: string
  readonly targetDataAt: string
  readonly returnPct: number
  readonly spyAdjustedReturnPct: number
}

interface IngestionRunRow {
  id: string
  source: CatalystSource
  checkpoint_before: string
  checkpoint_after: string | null
  started_at: string
  completed_at: string | null
  status: IngestionRunStatus
  items_seen: number
  items_fetched: number
  items_failed: number
  error_summary: string | null
  created_at: string
}

interface SourceItemRow {
  id: number
  source: CatalystSource
  accession: string
  cik: string
  ticker: string | null
  form: CatalystForm
  accepted_at: string
  observed_at: string
  filing_url: string
  exhibit_url: string | null
  content_hash: string | null
  fetch_status: SourceItemFetchStatus
  fetched_at: string | null
  fetch_error: string | null
  metadata_json: string
  created_at: string
}

interface CatalystEventRow {
  id: string
  source_item_id: number
  event_type: CatalystEventType
  facts_json: string
  evidence_json: string
  extraction_status: CatalystExtractionStatus
  direction: CatalystDirection
  materiality: CatalystMateriality
  rule_version: string
  rule_snapshot_json: string
  snapshot_sha256: string
  extracted_at: string
  created_at: string
}

interface OpportunityRow {
  id: string
  event_id: string
  ticker: string
  issuer: string
  lifecycle: OpportunityLifecycle
  market_state: OpportunityMarketState
  extension_state: OpportunityExtensionState
  close_reason: OpportunityCloseReason | null
  reference_price: number | null
  reference_price_at: string | null
  opened_at: string
  updated_at: string
  expires_at: string | null
  created_at: string
}

interface StateChangeRow {
  id: string
  opportunity_id: string
  transition_key: string
  from_lifecycle: OpportunityLifecycle | null
  to_lifecycle: OpportunityLifecycle
  from_market_state: OpportunityMarketState | null
  to_market_state: OpportunityMarketState
  from_extension_state: OpportunityExtensionState | null
  to_extension_state: OpportunityExtensionState
  close_reason: OpportunityCloseReason | null
  trigger: string
  reason: string
  market_data_at: string | null
  recorded_at: string
  rule_version: string
  snapshot_json: string
  snapshot_sha256: string
}

interface OutcomeRow {
  opportunity_id: string
  horizon: OpportunityOutcomeHorizon
  status: OpportunityOutcomeStatus
  resolved_at: string | null
  target_data_at: string | null
  return_pct: number | null
  spy_adjusted_return_pct: number | null
  method_version: string
  created_at: string
}

interface OpportunityReadRow extends OpportunityRow {
  source: CatalystSource
  accession: string
  form: CatalystForm
  accepted_at: string
  observed_at: string
  filing_url: string
  exhibit_url: string | null
  facts_json: string
  evidence_json: string
  extraction_status: CatalystExtractionStatus
  direction: CatalystDirection
  materiality: CatalystMateriality
  event_rule_version: string
  latest_market_snapshot_json: string | null
  latest_market_data_at: string | null
}

interface FeedbackRow {
  request_id: string
  opportunity_id: string
  rating: OpportunityFeedbackRating
  created_at: string
}

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const HASH_PATTERN = /^[0-9a-f]{64}$/

export class SqliteOpportunityRepository {
  constructor(private readonly database: DatabaseSync) {}

  startIngestionRun(input: StartIngestionRunInput): IngestionRunStart {
    validateStartIngestionRun(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.findRunBySourceCheckpoint(input.source, input.checkpoint)
      if (existing?.status === 'COMPLETED') {
        this.database.exec('COMMIT')
        return Object.freeze({ state: 'ALREADY_COMPLETED', run: existing })
      }
      if (existing?.status === 'RUNNING') {
        this.database.exec('COMMIT')
        return Object.freeze({ state: 'ALREADY_ACTIVE', run: existing })
      }
      if (existing?.status === 'FAILED') {
        this.database.prepare(`UPDATE catalyst_ingestion_runs SET
          started_at = ?, completed_at = NULL, checkpoint_after = NULL, status = 'RUNNING',
          items_seen = 0, items_fetched = 0, items_failed = 0, error_summary = NULL
          WHERE id = ?`).run(input.startedAt, existing.id)
        const run = this.findRunById(existing.id) as IngestionRun
        this.database.exec('COMMIT')
        return Object.freeze({ state: 'ACTIVE', run })
      }
      this.database.prepare(`INSERT INTO catalyst_ingestion_runs (
        id, source, checkpoint_before, started_at, status, created_at
      ) VALUES (?, ?, ?, ?, 'RUNNING', ?)`).run(
        input.id, input.source, input.checkpoint, input.startedAt, input.startedAt,
      )
      const run = this.findRunById(input.id) as IngestionRun
      this.database.exec('COMMIT')
      return Object.freeze({ state: 'ACTIVE', run })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  completeIngestionRun(input: CompleteIngestionRunInput): void {
    validateCompleteIngestionRun(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`UPDATE catalyst_ingestion_runs SET
        completed_at = ?, checkpoint_after = ?, status = 'COMPLETED',
        items_seen = ?, items_fetched = ?, items_failed = ?, error_summary = NULL
        WHERE id = ? AND status = 'RUNNING'`).run(
        input.completedAt, input.checkpointAfter, input.itemsSeen, input.itemsFetched,
        input.itemsFailed, input.id,
      )
      if (result.changes !== 1) throw new Error('ingestion run does not exist or has already ended')
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  failIngestionRun(id: string, completedAt: string, errorSummary: string): void {
    validateIdentifier(id, 'id', 128)
    validateTimestamp(completedAt, 'completedAt')
    validateBoundedString(errorSummary, 'errorSummary', 500)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`UPDATE catalyst_ingestion_runs SET
        completed_at = ?, status = 'FAILED', error_summary = ?, checkpoint_after = NULL
        WHERE id = ? AND status = 'RUNNING'`).run(completedAt, errorSummary, id)
      if (result.changes !== 1) throw new Error('ingestion run does not exist or has already ended')
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  getLatestCheckpoint(source: CatalystSource): string | null {
    validateSource(source)
    const row = this.database.prepare(`SELECT checkpoint_after FROM catalyst_ingestion_runs
      WHERE source = ? AND status = 'COMPLETED' ORDER BY completed_at DESC, id DESC LIMIT 1`).get(source) as
      unknown as { checkpoint_after: string } | undefined
    return row?.checkpoint_after ?? null
  }

  findRunById(id: string): IngestionRun | undefined {
    validateIdentifier(id, 'id', 128)
    const row = this.database.prepare('SELECT * FROM catalyst_ingestion_runs WHERE id = ?').get(id) as
      unknown as IngestionRunRow | undefined
    return row ? mapIngestionRun(row) : undefined
  }

  appendSourceItem(input: AppendSourceItemInput): Readonly<{ item: CatalystSourceItem; inserted: boolean }> {
    validateSourceItem(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO catalyst_source_items (
        source, accession, cik, ticker, form, accepted_at, observed_at, filing_url, exhibit_url,
        content_hash, fetch_status, fetched_at, fetch_error, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.source, input.accession, input.cik, input.ticker, input.form, input.acceptedAt,
          input.observedAt, input.filingUrl, input.exhibitUrl, input.contentHash, input.fetchStatus,
          input.fetchStatus === 'FETCHED' ? input.createdAt : null,
          input.fetchError ?? null, input.metadataJson, input.createdAt)
      const row = this.database.prepare(`SELECT * FROM catalyst_source_items
        WHERE source = ? AND (accession = ? OR (? IS NOT NULL AND content_hash = ?))
        ORDER BY id LIMIT 1`).get(input.source, input.accession, input.contentHash, input.contentHash) as
        unknown as SourceItemRow | undefined
      if (!row) throw new Error('source item insert did not produce a row')
      this.database.exec('COMMIT')
      return Object.freeze({ item: mapSourceItem(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  markSourceItemFetched(input: MarkSourceItemFetchedInput): CatalystSourceItem {
    validatePositiveInteger(input.id, 'id')
    validateHash(input.contentHash, 'contentHash')
    validateTimestamp(input.fetchedAt, 'fetchedAt')
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`UPDATE catalyst_source_items SET
        content_hash = ?, fetch_status = 'FETCHED', fetch_error = NULL, fetched_at = ? WHERE id = ?`).run(
        input.contentHash, input.fetchedAt, input.id,
      )
      if (result.changes !== 1) throw new Error('source item not found')
      const row = this.database.prepare('SELECT * FROM catalyst_source_items WHERE id = ?').get(input.id) as
        unknown as SourceItemRow
      this.database.exec('COMMIT')
      return mapSourceItem(row)
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  markSourceItemFailed(id: number, errorMessage: string): CatalystSourceItem {
    validatePositiveInteger(id, 'id')
    validateBoundedString(errorMessage, 'errorMessage', 500)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`UPDATE catalyst_source_items SET
        fetch_status = 'FAILED', fetch_error = ? WHERE id = ?`).run(errorMessage, id)
      if (result.changes !== 1) throw new Error('source item not found')
      const row = this.database.prepare('SELECT * FROM catalyst_source_items WHERE id = ?').get(id) as
        unknown as SourceItemRow
      this.database.exec('COMMIT')
      return mapSourceItem(row)
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listSourceItems(limit = 100): readonly CatalystSourceItem[] {
    validateLimit(limit)
    const rows = this.database.prepare(`SELECT * FROM catalyst_source_items
      ORDER BY observed_at DESC, id DESC LIMIT ?`).all(limit) as unknown as SourceItemRow[]
    return rows.map(mapSourceItem)
  }

  appendCatalystEvent(input: AppendCatalystEventInput): Readonly<{ event: CatalystEvent; inserted: boolean }> {
    validateCatalystEvent(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO catalyst_events (
        id, source_item_id, event_type, facts_json, evidence_json, extraction_status, direction,
        materiality, rule_version, rule_snapshot_json, snapshot_sha256, extracted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.id, input.sourceItemId, input.eventType, input.factsJson, input.evidenceJson,
          input.extractionStatus, input.direction, input.materiality, input.ruleVersion,
          input.ruleSnapshotJson, input.snapshotSha256, input.extractedAt, input.createdAt)
      const row = this.database.prepare(`SELECT * FROM catalyst_events
        WHERE id = ? OR (source_item_id = ? AND event_type = ?) ORDER BY id LIMIT 1`).get(
        input.id, input.sourceItemId, input.eventType,
      ) as unknown as CatalystEventRow | undefined
      if (!row) throw new Error('catalyst event insert did not produce a row')
      this.database.exec('COMMIT')
      return Object.freeze({ event: mapCatalystEvent(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  createOpportunity(input: CreateOpportunityInput): Readonly<{ opportunity: Opportunity; inserted: boolean }> {
    const normalized = validateOpportunity(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO opportunities (
        id, event_id, ticker, issuer, lifecycle, market_state, extension_state, close_reason,
        reference_price, reference_price_at, opened_at, updated_at, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(normalized.id, normalized.eventId, normalized.ticker, normalized.issuer, normalized.lifecycle,
          normalized.marketState, normalized.extensionState, normalized.closeReason, normalized.referencePrice,
          normalized.referencePriceAt, normalized.openedAt, normalized.updatedAt, normalized.expiresAt,
          normalized.createdAt)
      const row = this.database.prepare(`SELECT * FROM opportunities
        WHERE id = ? OR event_id = ? ORDER BY id LIMIT 1`).get(normalized.id, normalized.eventId) as
        unknown as OpportunityRow | undefined
      if (!row) throw new Error('opportunity insert did not produce a row')
      this.database.exec('COMMIT')
      return Object.freeze({ opportunity: mapOpportunity(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  findOpportunityById(id: string): Opportunity | undefined {
    validateIdentifier(id, 'id', 128)
    const row = this.database.prepare('SELECT * FROM opportunities WHERE id = ?').get(id) as
      unknown as OpportunityRow | undefined
    return row ? mapOpportunity(row) : undefined
  }

  listOpportunityMarketTargets(limit = 100, asOf?: string): readonly OpportunityMarketTarget[] {
    validateLimit(limit)
    if (asOf !== undefined) validateTimestamp(asOf, 'asOf')
    const query = asOf === undefined
      ? `SELECT o.*, s.accepted_at AS event_accepted_at, s.observed_at AS event_observed_at
        FROM opportunities o
        JOIN catalyst_events e ON e.id = o.event_id
        JOIN catalyst_source_items s ON s.id = e.source_item_id
        WHERE o.lifecycle IN ('QUALIFIED', 'ACTIVE')
        ORDER BY o.opened_at ASC, o.id ASC LIMIT ?`
      : `SELECT o.*, s.accepted_at AS event_accepted_at, s.observed_at AS event_observed_at
        FROM opportunities o
        JOIN catalyst_events e ON e.id = o.event_id
        JOIN catalyst_source_items s ON s.id = e.source_item_id
        WHERE o.lifecycle IN ('QUALIFIED', 'ACTIVE')
          AND (o.expires_at IS NULL OR o.expires_at > ?)
        ORDER BY o.opened_at ASC, o.id ASC LIMIT ?`
    const rows = (asOf === undefined
      ? this.database.prepare(query).all(limit)
      : this.database.prepare(query).all(asOf, limit)) as unknown as Array<OpportunityRow & {
        event_accepted_at: string
        event_observed_at: string
      }>
    return rows.map((row) => Object.freeze({
      ...mapOpportunity(row),
      eventAcceptedAt: row.event_accepted_at,
      eventObservedAt: row.event_observed_at,
    }))
  }

  setOpportunityReferencePrice(input: SetOpportunityReferencePriceInput): Readonly<{ opportunity: Opportunity; inserted: boolean }> {
    validateIdentifier(input.opportunityId, 'opportunityId', 128)
    if (!Number.isFinite(input.referencePrice) || input.referencePrice <= 0) throw new Error('referencePrice must be positive')
    validateTimestamp(input.referencePriceAt, 'referencePriceAt')
    validateTimestamp(input.recordedAt, 'recordedAt')
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const row = this.database.prepare('SELECT * FROM opportunities WHERE id = ?').get(input.opportunityId) as
        unknown as OpportunityRow | undefined
      if (!row) throw new Error('opportunity not found')
      if (row.reference_price !== null || row.reference_price_at !== null) {
        if (row.reference_price !== input.referencePrice || row.reference_price_at !== input.referencePriceAt) {
          throw new Error('opportunity reference price is immutable')
        }
        this.database.exec('COMMIT')
        return Object.freeze({ opportunity: mapOpportunity(row), inserted: false })
      }
      if (input.recordedAt < row.updated_at) throw new Error('reference price is older than current opportunity state')
      this.database.prepare(`UPDATE opportunities SET reference_price = ?, reference_price_at = ? WHERE id = ?`)
        .run(input.referencePrice, input.referencePriceAt, input.opportunityId)
      const updated = this.database.prepare('SELECT * FROM opportunities WHERE id = ?').get(input.opportunityId) as
        unknown as OpportunityRow
      this.database.exec('COMMIT')
      return Object.freeze({ opportunity: mapOpportunity(updated), inserted: true })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  appendStateChange(input: AppendOpportunityStateChangeInput): Readonly<{ stateChange: OpportunityStateChange; inserted: boolean }> {
    const normalized = validateStateChange(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.database.prepare('SELECT * FROM opportunity_state_changes WHERE transition_key = ?')
        .get(normalized.transitionKey) as unknown as StateChangeRow | undefined
      if (existing) {
        if (existing.opportunity_id !== normalized.opportunityId) {
          throw new Error('transitionKey is already bound to another opportunity')
        }
        if (normalized.trigger === 'MARKET_REACTION' && existing.trigger === 'MARKET_REACTION'
          && (existing.to_market_state !== normalized.toMarketState
            || existing.to_extension_state !== normalized.toExtensionState
            || existing.market_data_at !== normalized.marketDataAt
            || existing.snapshot_sha256 !== normalized.snapshotSha256)) {
          throw new Error('market transition sequence was reused with different values')
        }
        this.database.exec('COMMIT')
        return Object.freeze({ stateChange: mapStateChange(existing), inserted: false })
      }
      const opportunity = this.database.prepare('SELECT * FROM opportunities WHERE id = ?').get(normalized.opportunityId) as
        unknown as OpportunityRow | undefined
      if (!opportunity) throw new Error('opportunity not found')
      if (normalized.recordedAt < opportunity.updated_at) {
        throw new Error('state change is older than the current opportunity state')
      }
      if (normalized.marketDataAt) {
        const latest = this.database.prepare(`SELECT market_data_at FROM opportunity_state_changes
          WHERE opportunity_id = ? AND market_data_at IS NOT NULL ORDER BY market_data_at DESC LIMIT 1`).get(
          normalized.opportunityId,
        ) as unknown as { market_data_at: string } | undefined
        if (latest && normalized.marketDataAt < latest.market_data_at) {
          throw new Error('state change market data is out of order')
        }
      }
      this.database.prepare(`INSERT INTO opportunity_state_changes (
        id, opportunity_id, transition_key, from_lifecycle, to_lifecycle, from_market_state,
        to_market_state, from_extension_state, to_extension_state, close_reason, trigger, reason,
        market_data_at, recorded_at, rule_version, snapshot_json, snapshot_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        normalized.id, normalized.opportunityId, normalized.transitionKey, normalized.fromLifecycle,
        normalized.toLifecycle, normalized.fromMarketState, normalized.toMarketState,
        normalized.fromExtensionState, normalized.toExtensionState, normalized.closeReason,
        normalized.trigger, normalized.reason, normalized.marketDataAt, normalized.recordedAt,
        normalized.ruleVersion, normalized.snapshotJson, normalized.snapshotSha256,
      )
      this.database.prepare(`UPDATE opportunities SET lifecycle = ?, market_state = ?, extension_state = ?,
        close_reason = ?, updated_at = ? WHERE id = ?`).run(
        normalized.toLifecycle, normalized.toMarketState, normalized.toExtensionState,
        normalized.closeReason ?? null, normalized.recordedAt, normalized.opportunityId,
      )
      const row = this.database.prepare('SELECT * FROM opportunity_state_changes WHERE id = ?').get(normalized.id) as
        unknown as StateChangeRow
      this.database.exec('COMMIT')
      return Object.freeze({ stateChange: mapStateChange(row), inserted: true })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  appendOutcome(input: AppendOpportunityOutcomeInput): Readonly<{ outcome: OpportunityOutcome; inserted: boolean }> {
    const normalized = validateOutcome(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO opportunity_outcomes (
        opportunity_id, horizon, status, method_version, created_at
      ) VALUES (?, ?, 'PENDING', ?, ?)`).run(
        normalized.opportunityId, normalized.horizon, normalized.methodVersion, normalized.createdAt,
      )
      const row = this.database.prepare(`SELECT * FROM opportunity_outcomes
        WHERE opportunity_id = ? AND horizon = ?`).get(normalized.opportunityId, normalized.horizon) as
        unknown as OutcomeRow | undefined
      if (!row) throw new Error('opportunity outcome insert did not produce a row')
      this.database.exec('COMMIT')
      return Object.freeze({ outcome: mapOutcome(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  resolveOutcome(input: ResolveOpportunityOutcomeInput): boolean {
    validateResolveOutcome(input)
    const result = this.database.prepare(`UPDATE opportunity_outcomes SET
      status = 'RESOLVED', resolved_at = ?, target_data_at = ?, return_pct = ?, spy_adjusted_return_pct = ?
      WHERE opportunity_id = ? AND horizon = ? AND status = 'PENDING'`).run(
      input.resolvedAt, input.targetDataAt, input.returnPct, input.spyAdjustedReturnPct,
      input.opportunityId, input.horizon,
    )
    return result.changes === 1
  }

  listOutcomes(opportunityId: string): readonly OpportunityOutcome[] {
    validateIdentifier(opportunityId, 'opportunityId', 128)
    const rows = this.database.prepare(`SELECT * FROM opportunity_outcomes
      WHERE opportunity_id = ? ORDER BY CASE horizon WHEN '1H' THEN 1 WHEN 'CLOSE' THEN 2
      WHEN '1D' THEN 3 ELSE 4 END`).all(opportunityId) as unknown as OutcomeRow[]
    return rows.map(mapOutcome)
  }

  getOpportunityRadarStatus(): OpportunityRadarStatusRecord {
    const counts = this.database.prepare(`SELECT
      SUM(CASE WHEN lifecycle = 'ACTIVE' THEN 1 ELSE 0 END) AS active_count,
      SUM(CASE WHEN lifecycle = 'CLOSED' THEN 1 ELSE 0 END) AS closed_count,
      SUM(CASE WHEN lifecycle = 'ACTIVE' AND market_state = 'DELAYED' THEN 1 ELSE 0 END) AS delayed_count,
      SUM(CASE WHEN lifecycle = 'ACTIVE' AND (
        reference_price IS NULL OR NOT EXISTS (
          SELECT 1 FROM opportunity_state_changes sc
          WHERE sc.opportunity_id = opportunities.id AND sc.trigger = 'MARKET_REACTION'
            AND sc.market_data_at IS NOT NULL
        )
      ) THEN 1 ELSE 0 END) AS missing_count
      FROM opportunities`).get() as unknown as {
        active_count: number | null
        closed_count: number | null
        delayed_count: number | null
        missing_count: number | null
      }
    const feedbackCounts = this.database.prepare(`SELECT
      SUM(CASE WHEN rating = 'USEFUL' THEN 1 ELSE 0 END) AS useful_count,
      SUM(CASE WHEN rating = 'NOISY' THEN 1 ELSE 0 END) AS noisy_count,
      SUM(CASE WHEN rating = 'MISLEADING' THEN 1 ELSE 0 END) AS misleading_count
      FROM opportunity_feedback`).get() as unknown as {
        useful_count: number | null
        noisy_count: number | null
        misleading_count: number | null
      }
    const outcomeCounts = this.database.prepare(`SELECT
      SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_count,
      SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved_count
      FROM opportunity_outcomes`).get() as unknown as {
        pending_count: number | null
        resolved_count: number | null
      }
    const poll = this.database.prepare(`SELECT COALESCE(completed_at, started_at) AS attempted_at, status
      FROM catalyst_ingestion_runs WHERE source = 'SEC'
      ORDER BY COALESCE(completed_at, started_at) DESC, id DESC LIMIT 1`).get() as unknown as {
        attempted_at: string
        status: IngestionRunStatus
      } | undefined
    const success = this.database.prepare(`SELECT completed_at FROM catalyst_ingestion_runs
      WHERE source = 'SEC' AND status = 'COMPLETED' ORDER BY completed_at DESC, id DESC LIMIT 1`).get() as
      unknown as { completed_at: string } | undefined
    const failure = this.database.prepare(`SELECT completed_at, error_summary FROM catalyst_ingestion_runs
      WHERE source = 'SEC' AND status = 'FAILED' ORDER BY completed_at DESC, id DESC LIMIT 1`).get() as
      unknown as { completed_at: string; error_summary: string } | undefined
    const market = this.database.prepare(`SELECT MAX(market_data_at) AS market_data_at
      FROM opportunity_state_changes WHERE trigger = 'MARKET_REACTION'`).get() as
      unknown as { market_data_at: string | null }
    return Object.freeze({
      activeCount: counts.active_count ?? 0,
      closedCount: counts.closed_count ?? 0,
      feedbackUsefulCount: feedbackCounts.useful_count ?? 0,
      feedbackNoisyCount: feedbackCounts.noisy_count ?? 0,
      feedbackMisleadingCount: feedbackCounts.misleading_count ?? 0,
      outcomePendingCount: outcomeCounts.pending_count ?? 0,
      outcomeResolvedCount: outcomeCounts.resolved_count ?? 0,
      delayedCount: counts.delayed_count ?? 0,
      missingMarketDataCount: counts.missing_count ?? 0,
      latestSecPollAt: poll?.attempted_at ?? null,
      latestSecPollStatus: poll?.status ?? null,
      lastSuccessAt: success?.completed_at ?? null,
      lastFailureAt: failure?.completed_at ?? null,
      lastFailureError: failure?.error_summary ?? null,
      marketDataAt: market.market_data_at,
    })
  }

  listOpportunityReadRecords(query: OpportunityReadQuery): readonly OpportunityReadRecord[] {
    validateLimit(query.limit)
    validateLifecycle(query.lifecycle)
    if (query.marketState !== undefined) validateMarketState(query.marketState)
    if (query.before) {
      validateTimestamp(query.before.updatedAt, 'before.updatedAt')
      validateIdentifier(query.before.id, 'before.id', 128)
    }
    let conditions: readonly string[] = ['o.lifecycle = ?']
    let values: readonly (string | number)[] = [query.lifecycle]
    if (query.marketState !== undefined) {
      conditions = [...conditions, 'o.market_state = ?']
      values = [...values, query.marketState]
    }
    if (query.before) {
      conditions = [...conditions, '(o.updated_at < ? OR (o.updated_at = ? AND o.id < ?))']
      values = [...values, query.before.updatedAt, query.before.updatedAt, query.before.id]
    }
    values = [...values, query.limit]
    const rows = this.database.prepare(`SELECT o.*, s.source, s.accession, s.form,
      s.accepted_at, s.observed_at, s.filing_url, s.exhibit_url,
      e.facts_json, e.evidence_json, e.extraction_status, e.direction, e.materiality,
      e.rule_version AS event_rule_version,
      (SELECT sc.snapshot_json FROM opportunity_state_changes sc
        WHERE sc.opportunity_id = o.id AND sc.trigger = 'MARKET_REACTION'
        ORDER BY sc.recorded_at DESC, sc.id DESC LIMIT 1) AS latest_market_snapshot_json,
      (SELECT sc.market_data_at FROM opportunity_state_changes sc
        WHERE sc.opportunity_id = o.id AND sc.trigger = 'MARKET_REACTION'
        ORDER BY sc.recorded_at DESC, sc.id DESC LIMIT 1) AS latest_market_data_at
      FROM opportunities o
      JOIN catalyst_events e ON e.id = o.event_id
      JOIN catalyst_source_items s ON s.id = e.source_item_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY o.updated_at DESC, o.id DESC LIMIT ?`).all(...values) as unknown as OpportunityReadRow[]
    return rows.map(mapOpportunityReadRecord)
  }

  findOpportunityReadRecord(id: string): OpportunityReadRecord | undefined {
    validateIdentifier(id, 'id', 128)
    const row = this.database.prepare(`SELECT o.*, s.source, s.accession, s.form,
      s.accepted_at, s.observed_at, s.filing_url, s.exhibit_url,
      e.facts_json, e.evidence_json, e.extraction_status, e.direction, e.materiality,
      e.rule_version AS event_rule_version,
      (SELECT sc.snapshot_json FROM opportunity_state_changes sc
        WHERE sc.opportunity_id = o.id AND sc.trigger = 'MARKET_REACTION'
        ORDER BY sc.recorded_at DESC, sc.id DESC LIMIT 1) AS latest_market_snapshot_json,
      (SELECT sc.market_data_at FROM opportunity_state_changes sc
        WHERE sc.opportunity_id = o.id AND sc.trigger = 'MARKET_REACTION'
        ORDER BY sc.recorded_at DESC, sc.id DESC LIMIT 1) AS latest_market_data_at
      FROM opportunities o
      JOIN catalyst_events e ON e.id = o.event_id
      JOIN catalyst_source_items s ON s.id = e.source_item_id
      WHERE o.id = ?`).get(id) as unknown as OpportunityReadRow | undefined
    return row ? mapOpportunityReadRecord(row) : undefined
  }

  listStateChanges(opportunityId: string): readonly OpportunityStateChange[] {
    validateIdentifier(opportunityId, 'opportunityId', 128)
    const rows = this.database.prepare(`SELECT * FROM opportunity_state_changes
      WHERE opportunity_id = ? ORDER BY recorded_at ASC, id ASC`).all(opportunityId) as unknown as StateChangeRow[]
    return rows.map(mapStateChange)
  }

  appendFeedback(input: AppendOpportunityFeedbackInput): Readonly<{ feedback: OpportunityFeedback; inserted: boolean }> {
    validateUuid(input.requestId, 'requestId')
    validateIdentifier(input.opportunityId, 'opportunityId', 128)
    validateFeedbackRating(input.rating)
    validateTimestamp(input.createdAt, 'createdAt')
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.database.prepare('SELECT * FROM opportunity_feedback WHERE request_id = ?')
        .get(input.requestId) as unknown as FeedbackRow | undefined
      if (existing) {
        if (existing.opportunity_id !== input.opportunityId || existing.rating !== input.rating) {
          throw new Error('requestId is already bound to different feedback')
        }
        this.database.exec('COMMIT')
        return Object.freeze({ feedback: mapFeedback(existing), inserted: false })
      }
      const opportunity = this.database.prepare('SELECT 1 FROM opportunities WHERE id = ?').get(input.opportunityId)
      if (!opportunity) throw new Error('opportunity not found')
      this.database.prepare(`INSERT INTO opportunity_feedback (request_id, opportunity_id, rating, created_at)
        VALUES (?, ?, ?, ?)`).run(input.requestId, input.opportunityId, input.rating, input.createdAt)
      this.database.exec('COMMIT')
      return Object.freeze({ feedback: Object.freeze({ ...input }), inserted: true })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private findRunBySourceCheckpoint(source: CatalystSource, checkpoint: string): IngestionRun | undefined {
    const row = this.database.prepare(`SELECT * FROM catalyst_ingestion_runs
      WHERE source = ? AND checkpoint_before = ?`).get(source, checkpoint) as unknown as IngestionRunRow | undefined
    return row ? mapIngestionRun(row) : undefined
  }
}

function mapIngestionRun(row: IngestionRunRow): IngestionRun {
  return Object.freeze({
    id: row.id, source: row.source, checkpointBefore: row.checkpoint_before,
    checkpointAfter: row.checkpoint_after, startedAt: row.started_at, completedAt: row.completed_at,
    status: row.status, itemsSeen: row.items_seen, itemsFetched: row.items_fetched,
    itemsFailed: row.items_failed, errorSummary: row.error_summary, createdAt: row.created_at,
  })
}

function mapSourceItem(row: SourceItemRow): CatalystSourceItem {
  return Object.freeze({
    source: row.source, accession: row.accession, cik: row.cik, ticker: row.ticker, form: row.form,
    acceptedAt: row.accepted_at, observedAt: row.observed_at, filingUrl: row.filing_url,
    exhibitUrl: row.exhibit_url, contentHash: row.content_hash, fetchStatus: row.fetch_status,
    fetchError: row.fetch_error, metadataJson: row.metadata_json, createdAt: row.created_at,
    id: row.id, fetchedAt: row.fetched_at,
  })
}

function mapCatalystEvent(row: CatalystEventRow): CatalystEvent {
  return Object.freeze({
    id: row.id, sourceItemId: row.source_item_id, eventType: row.event_type, factsJson: row.facts_json,
    evidenceJson: row.evidence_json, extractionStatus: row.extraction_status, direction: row.direction,
    materiality: row.materiality, ruleVersion: row.rule_version, ruleSnapshotJson: row.rule_snapshot_json,
    snapshotSha256: row.snapshot_sha256, extractedAt: row.extracted_at, createdAt: row.created_at,
  })
}

function mapOpportunity(row: OpportunityRow): Opportunity {
  return Object.freeze({
    id: row.id, eventId: row.event_id, ticker: row.ticker, issuer: row.issuer, lifecycle: row.lifecycle,
    marketState: row.market_state, extensionState: row.extension_state, closeReason: row.close_reason,
    referencePrice: row.reference_price, referencePriceAt: row.reference_price_at, openedAt: row.opened_at,
    updatedAt: row.updated_at, expiresAt: row.expires_at, createdAt: row.created_at,
  })
}

function mapStateChange(row: StateChangeRow): OpportunityStateChange {
  return Object.freeze({
    id: row.id, opportunityId: row.opportunity_id, transitionKey: row.transition_key,
    fromLifecycle: row.from_lifecycle, toLifecycle: row.to_lifecycle, fromMarketState: row.from_market_state,
    toMarketState: row.to_market_state, fromExtensionState: row.from_extension_state,
    toExtensionState: row.to_extension_state, trigger: row.trigger, reason: row.reason,
    marketDataAt: row.market_data_at, recordedAt: row.recorded_at, ruleVersion: row.rule_version,
    snapshotJson: row.snapshot_json, snapshotSha256: row.snapshot_sha256, closeReason: row.close_reason,
  })
}

function mapOutcome(row: OutcomeRow): OpportunityOutcome {
  return Object.freeze({
    opportunityId: row.opportunity_id, horizon: row.horizon, status: row.status,
    methodVersion: row.method_version, createdAt: row.created_at, resolvedAt: row.resolved_at,
    targetDataAt: row.target_data_at, returnPct: row.return_pct,
    spyAdjustedReturnPct: row.spy_adjusted_return_pct,
  })
}

function mapOpportunityReadRecord(row: OpportunityReadRow): OpportunityReadRecord {
  return Object.freeze({
    ...mapOpportunity(row), source: row.source, accession: row.accession, form: row.form,
    acceptedAt: row.accepted_at, observedAt: row.observed_at, filingUrl: row.filing_url,
    exhibitUrl: row.exhibit_url, factsJson: row.facts_json, evidenceJson: row.evidence_json,
    extractionStatus: row.extraction_status, direction: row.direction, materiality: row.materiality,
    ruleVersion: row.event_rule_version,
    latestMarketSnapshotJson: row.latest_market_snapshot_json,
    latestMarketDataAt: row.latest_market_data_at,
  })
}

function mapFeedback(row: FeedbackRow): OpportunityFeedback {
  return Object.freeze({
    requestId: row.request_id, opportunityId: row.opportunity_id,
    rating: row.rating, createdAt: row.created_at,
  })
}

function validateStartIngestionRun(input: StartIngestionRunInput): void {
  validateIdentifier(input.id, 'id', 128)
  validateSource(input.source)
  validateBoundedString(input.checkpoint, 'checkpoint', 500)
  validateTimestamp(input.startedAt, 'startedAt')
}

function validateCompleteIngestionRun(input: CompleteIngestionRunInput): void {
  validateIdentifier(input.id, 'id', 128)
  validateTimestamp(input.completedAt, 'completedAt')
  validateBoundedString(input.checkpointAfter, 'checkpointAfter', 500)
  validateNonNegativeInteger(input.itemsSeen, 'itemsSeen')
  validateNonNegativeInteger(input.itemsFetched, 'itemsFetched')
  validateNonNegativeInteger(input.itemsFailed, 'itemsFailed')
  if (input.itemsFetched > input.itemsSeen || input.itemsFailed > input.itemsSeen) {
    throw new Error('ingestion counters cannot exceed itemsSeen')
  }
}

function validateSourceItem(input: AppendSourceItemInput): void {
  validateSource(input.source)
  validateBoundedString(input.accession, 'accession', 80)
  if (!/^\d{1,10}$/.test(input.cik)) throw new Error('cik must contain 1–10 digits')
  if (input.ticker !== null && !/^[A-Z][A-Z0-9.-]{0,9}$/.test(input.ticker)) throw new Error('ticker must be uppercase')
  if (!['8-K', '6-K'].includes(input.form)) throw new Error('form must be 8-K or 6-K')
  validateTimestamp(input.acceptedAt, 'acceptedAt')
  validateTimestamp(input.observedAt, 'observedAt')
  validateSecUrl(input.filingUrl, 'filingUrl')
  if (input.exhibitUrl !== null) validateSecUrl(input.exhibitUrl, 'exhibitUrl')
  if (input.contentHash !== null) validateHash(input.contentHash, 'contentHash')
  if (!['DISCOVERED', 'FETCHED', 'FAILED', 'SKIPPED'].includes(input.fetchStatus)) throw new Error('invalid fetchStatus')
  if (input.fetchStatus === 'FAILED') {
    if (!input.fetchError) throw new Error('fetchError is required for FAILED source items')
    validateBoundedString(input.fetchError, 'fetchError', 500)
  }
  validateJson(input.metadataJson, 'metadataJson')
  validateTimestamp(input.createdAt, 'createdAt')
}

function validateCatalystEvent(input: AppendCatalystEventInput): void {
  validateIdentifier(input.id, 'id', 128)
  validatePositiveInteger(input.sourceItemId, 'sourceItemId')
  if (input.eventType !== 'CLINICAL_TOPLINE') throw new Error('unsupported eventType')
  validateJson(input.factsJson, 'factsJson')
  validateJson(input.evidenceJson, 'evidenceJson')
  if (!['PENDING', 'VERIFIED', 'INCOMPLETE', 'DISQUALIFIED', 'ERROR'].includes(input.extractionStatus)) throw new Error('invalid extractionStatus')
  if (!['POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN'].includes(input.direction)) throw new Error('invalid direction')
  if (!['HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'].includes(input.materiality)) throw new Error('invalid materiality')
  validateBoundedString(input.ruleVersion, 'ruleVersion', 64)
  validateJson(input.ruleSnapshotJson, 'ruleSnapshotJson')
  validateHash(input.snapshotSha256, 'snapshotSha256')
  validateTimestamp(input.extractedAt, 'extractedAt')
  validateTimestamp(input.createdAt, 'createdAt')
}

function validateOpportunity(input: CreateOpportunityInput): Opportunity {
  validateIdentifier(input.id, 'id', 128)
  validateIdentifier(input.eventId, 'eventId', 128)
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(input.ticker)) throw new Error('ticker must be uppercase')
  validateBoundedString(input.issuer, 'issuer', 300)
  validateLifecycle(input.lifecycle)
  validateMarketState(input.marketState)
  validateExtensionState(input.extensionState)
  const closeReason = input.closeReason ?? null
  if (input.lifecycle === 'CLOSED' && closeReason === null) throw new Error('closed opportunities require closeReason')
  if (input.lifecycle !== 'CLOSED' && closeReason !== null) throw new Error('only closed opportunities can have closeReason')
  if (input.referencePrice !== null && (!Number.isFinite(input.referencePrice) || input.referencePrice <= 0)) throw new Error('referencePrice must be positive')
  if ((input.referencePrice === null) !== (input.referencePriceAt === null)) throw new Error('referencePrice and referencePriceAt must be provided together')
  if (input.referencePriceAt !== null) validateTimestamp(input.referencePriceAt, 'referencePriceAt')
  validateTimestamp(input.openedAt, 'openedAt')
  validateTimestamp(input.updatedAt, 'updatedAt')
  if (input.expiresAt !== null) validateTimestamp(input.expiresAt, 'expiresAt')
  const createdAt = input.createdAt ?? input.openedAt
  validateTimestamp(createdAt, 'createdAt')
  return Object.freeze({ ...input, closeReason, createdAt })
}

function validateStateChange(input: AppendOpportunityStateChangeInput): AppendOpportunityStateChangeInput & { closeReason: OpportunityCloseReason | null } {
  validateIdentifier(input.id, 'id', 128)
  validateIdentifier(input.opportunityId, 'opportunityId', 128)
  validateBoundedString(input.transitionKey, 'transitionKey', 300)
  if (input.fromLifecycle !== null) validateLifecycle(input.fromLifecycle)
  validateLifecycle(input.toLifecycle)
  if (input.fromMarketState !== null) validateMarketState(input.fromMarketState)
  validateMarketState(input.toMarketState)
  if (input.fromExtensionState !== null) validateExtensionState(input.fromExtensionState)
  validateExtensionState(input.toExtensionState)
  validateBoundedString(input.trigger, 'trigger', 100)
  validateBoundedString(input.reason, 'reason', 500)
  if (input.marketDataAt !== null) validateTimestamp(input.marketDataAt, 'marketDataAt')
  validateTimestamp(input.recordedAt, 'recordedAt')
  validateBoundedString(input.ruleVersion, 'ruleVersion', 64)
  validateJson(input.snapshotJson, 'snapshotJson')
  validateHash(input.snapshotSha256, 'snapshotSha256')
  const closeReason = input.closeReason ?? null
  if (input.toLifecycle === 'CLOSED' && closeReason === null) throw new Error('closed state changes require closeReason')
  if (input.toLifecycle !== 'CLOSED' && closeReason !== null) throw new Error('only closed state changes can have closeReason')
  return Object.freeze({ ...input, closeReason })
}

function validateOutcome(input: AppendOpportunityOutcomeInput): AppendOpportunityOutcomeInput {
  validateIdentifier(input.opportunityId, 'opportunityId', 128)
  if (!['1H', 'CLOSE', '1D', '5D'].includes(input.horizon)) throw new Error('invalid outcome horizon')
  validateBoundedString(input.methodVersion, 'methodVersion', 64)
  validateTimestamp(input.createdAt, 'createdAt')
  return input
}

function validateResolveOutcome(input: ResolveOpportunityOutcomeInput): void {
  validateIdentifier(input.opportunityId, 'opportunityId', 128)
  if (!['1H', 'CLOSE', '1D', '5D'].includes(input.horizon)) throw new Error('invalid outcome horizon')
  validateTimestamp(input.resolvedAt, 'resolvedAt')
  validateTimestamp(input.targetDataAt, 'targetDataAt')
  if (!Number.isFinite(input.returnPct) || !Number.isFinite(input.spyAdjustedReturnPct)) throw new Error('outcome returns must be finite')
}

function validateSource(source: CatalystSource): void {
  if (source !== 'SEC') throw new Error('unsupported catalyst source')
}

function validateLifecycle(value: string): asserts value is OpportunityLifecycle {
  if (!['INGESTED', 'DUPLICATE', 'REJECTED', 'VERIFIED', 'INCOMPLETE', 'DISQUALIFIED', 'QUALIFIED', 'ACTIVE', 'CLOSED'].includes(value)) throw new Error('invalid opportunity lifecycle')
}

function validateMarketState(value: string): asserts value is OpportunityMarketState {
  if (!['PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING'].includes(value)) throw new Error('invalid opportunity market state')
}

function validateExtensionState(value: string): asserts value is OpportunityExtensionState {
  if (!['UNKNOWN', 'NOT_EXTENDED', 'MOVING', 'EXTENDED', 'FADED'].includes(value)) throw new Error('invalid opportunity extension state')
}

function validateTimestamp(value: string, name: string): void {
  if (!TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value))) throw new Error(`${name} must be an ISO-8601 UTC timestamp`)
}

function validateHash(value: string, name: string): void {
  if (!HASH_PATTERN.test(value)) throw new Error(`${name} must be a lowercase SHA-256 hash`)
}

function validateUuid(value: string, name: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new Error(`${name} must be a lowercase UUID`)
  }
}

function validateFeedbackRating(value: string): asserts value is OpportunityFeedbackRating {
  if (!['USEFUL', 'NOISY', 'MISLEADING'].includes(value)) throw new Error('invalid feedback rating')
}

function validateJson(value: string, name: string): void {
  try {
    JSON.parse(value)
  } catch {
    throw new Error(`${name} must be valid JSON`)
  }
}

function validateSecUrl(value: string, name: string): void {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.hostname !== 'www.sec.gov'
      || url.port !== '' || url.username !== '' || url.password !== '' || url.pathname === '/') throw new Error()
  } catch {
    throw new Error(`${name} must be an https://www.sec.gov URL`)
  }
}

function validateIdentifier(value: string, name: string, maxLength: number): void {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) throw new Error(`${name} must be 1–${maxLength} characters`)
}

function validateBoundedString(value: string, name: string, maxLength: number): void {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) throw new Error(`${name} must be 1–${maxLength} characters`)
}

function validatePositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
}

function validateNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`)
}

function validateLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) throw new Error('limit must be between 1 and 1000')
}
