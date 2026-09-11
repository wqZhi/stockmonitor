import assert from 'node:assert/strict'
import test from 'node:test'

import { DatabaseSync } from 'node:sqlite'

import { openSignalDatabase } from './database.ts'
import { applyOpportunityRadarMigration } from './migrations/v16-opportunity-radar.ts'
import {
  SqliteOpportunityRepository,
  type AppendCatalystEventInput,
  type AppendOpportunityStateChangeInput,
  type AppendOpportunityOutcomeInput,
  type AppendSourceItemInput,
} from './opportunity-repository.ts'

const timestamps = Object.freeze({
  started: '2026-08-20T13:00:00.000Z',
  observed: '2026-08-20T13:00:01.000Z',
  accepted: '2026-08-20T12:59:00.000Z',
  extracted: '2026-08-20T13:00:02.000Z',
})

const sourceItem: AppendSourceItemInput = Object.freeze({
  source: 'SEC',
  accession: '0001234567-26-000001',
  cik: '0001234567',
  ticker: 'ABCD',
  form: '8-K',
  acceptedAt: timestamps.accepted,
  observedAt: timestamps.observed,
  filingUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/abcd-8k.htm',
  exhibitUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/ex991.htm',
  contentHash: 'a'.repeat(64),
  fetchStatus: 'FETCHED',
  metadataJson: '{"form":"8-K"}',
  createdAt: timestamps.observed,
})

const event: AppendCatalystEventInput = Object.freeze({
  id: 'event-1',
  sourceItemId: 1,
  eventType: 'CLINICAL_TOPLINE',
  factsJson: '{"phase":"PHASE_3","resultType":"TOPLINE","primaryEndpoint":"MET","safety":"NO_EXPLICIT_NEW_SIGNAL"}',
  evidenceJson: '[{"field":"primaryEndpoint","excerpt":"The primary endpoint was met."}]',
  extractionStatus: 'VERIFIED',
  direction: 'POSITIVE',
  materiality: 'HIGH',
  ruleVersion: 'clinical-topline-v1',
  ruleSnapshotJson: '{"version":"clinical-topline-v1"}',
  snapshotSha256: 'b'.repeat(64),
  extractedAt: timestamps.extracted,
  createdAt: timestamps.extracted,
})

const opportunity = Object.freeze({
  id: 'opportunity-1',
  eventId: 'event-1',
  ticker: 'ABCD',
  issuer: 'ABCD Therapeutics, Inc.',
  lifecycle: 'QUALIFIED' as const,
  marketState: 'PENDING_DATA' as const,
  extensionState: 'UNKNOWN' as const,
  referencePrice: null,
  referencePriceAt: null,
  openedAt: timestamps.extracted,
  updatedAt: timestamps.extracted,
  expiresAt: '2026-08-27T20:00:00.000Z',
})

function createRepository(): SqliteOpportunityRepository {
  return new SqliteOpportunityRepository(openSignalDatabase(':memory:'))
}

test('v16 migration creates six opportunity tables and is idempotent', () => {
  const database = openSignalDatabase(':memory:')
  const tables = database.prepare(`SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN (
      'catalyst_ingestion_runs', 'catalyst_source_items', 'catalyst_events',
      'opportunities', 'opportunity_state_changes', 'opportunity_outcomes'
    ) ORDER BY name`).all() as unknown as Array<{ name: string }>

  assert.deepEqual(tables.map(({ name }) => name), [
    'catalyst_events',
    'catalyst_ingestion_runs',
    'catalyst_source_items',
    'opportunities',
    'opportunity_outcomes',
    'opportunity_state_changes',
  ])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 16').get()?.count, 1)
  database.exec('BEGIN; COMMIT;')
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
})

test('v16 migration repairs early local draft tables without rebuilding them', () => {
  const database = new DatabaseSync(':memory:')
  database.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    INSERT INTO schema_migrations (version, applied_at)
      VALUES (16, '2026-08-20T00:00:00.000Z');
    CREATE TABLE opportunities (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      ticker TEXT NOT NULL,
      issuer TEXT NOT NULL,
      lifecycle TEXT NOT NULL,
      market_state TEXT NOT NULL,
      extension_state TEXT NOT NULL,
      reference_price REAL,
      reference_price_at TEXT,
      opened_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE opportunity_state_changes (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT NOT NULL,
      transition_key TEXT NOT NULL UNIQUE,
      from_lifecycle TEXT,
      to_lifecycle TEXT NOT NULL,
      from_market_state TEXT,
      to_market_state TEXT NOT NULL,
      from_extension_state TEXT,
      to_extension_state TEXT NOT NULL,
      trigger TEXT NOT NULL,
      reason TEXT NOT NULL,
      market_data_at TEXT,
      recorded_at TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      snapshot_sha256 TEXT NOT NULL
    );
  `)

  applyOpportunityRadarMigration(database)
  applyOpportunityRadarMigration(database)

  const opportunityColumns = database.prepare('PRAGMA table_info(opportunities)')
    .all() as unknown as Array<{ name: string }>
  const stateChangeColumns = database.prepare('PRAGMA table_info(opportunity_state_changes)')
    .all() as unknown as Array<{ name: string }>

  assert.ok(opportunityColumns.some((column) => column.name === 'close_reason'))
  assert.ok(stateChangeColumns.some((column) => column.name === 'close_reason'))
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 16').get()?.count, 1)
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
})

test('ingestion checkpoint advances only when a completed run commits and retries are idempotent', () => {
  const repository = createRepository()
  const first = repository.startIngestionRun({
    id: 'run-1', source: 'SEC', checkpoint: 'cursor-0', startedAt: timestamps.started,
  })
  const repeated = repository.startIngestionRun({
    id: 'run-retry', source: 'SEC', checkpoint: 'cursor-0', startedAt: '2026-08-20T13:01:00.000Z',
  })

  assert.equal(first.state, 'ACTIVE')
  assert.equal(repeated.state, 'ALREADY_ACTIVE')
  assert.equal(repository.getLatestCheckpoint('SEC'), null)

  repository.failIngestionRun('run-1', '2026-08-20T13:01:01.000Z', 'temporary provider failure')
  assert.equal(repository.getLatestCheckpoint('SEC'), null)
  const retry = repository.startIngestionRun({
    id: 'run-retry-2', source: 'SEC', checkpoint: 'cursor-0', startedAt: '2026-08-20T13:02:00.000Z',
  })
  assert.equal(retry.state, 'ACTIVE')
  assert.equal(retry.run.id, 'run-1')

  repository.completeIngestionRun({
    id: 'run-1', completedAt: '2026-08-20T13:02:01.000Z', checkpointAfter: 'cursor-1',
    itemsSeen: 3, itemsFetched: 2, itemsFailed: 1,
  })
  assert.equal(repository.getLatestCheckpoint('SEC'), 'cursor-1')
  assert.equal(repository.startIngestionRun({
    id: 'run-duplicate', source: 'SEC', checkpoint: 'cursor-0', startedAt: timestamps.started,
  }).state, 'ALREADY_COMPLETED')
  assert.throws(() => repository.completeIngestionRun({
    id: 'run-1', completedAt: 'not-a-timestamp', checkpointAfter: 'cursor-2',
    itemsSeen: 0, itemsFetched: 0, itemsFailed: 0,
  }), /completedAt/)
  assert.equal(repository.getLatestCheckpoint('SEC'), 'cursor-1')
})

test('source accession and content hash are deduplicated without overwriting the first item', () => {
  const repository = createRepository()
  const first = repository.appendSourceItem(sourceItem)
  const accessionRetry = repository.appendSourceItem({ ...sourceItem, ticker: 'WRONG' })
  const hashRetry = repository.appendSourceItem({
    ...sourceItem, accession: '0001234567-26-000002',
    filingUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000002/other.htm',
  })

  assert.equal(first.inserted, true)
  assert.equal(accessionRetry.inserted, false)
  assert.equal(hashRetry.inserted, false)
  assert.equal(accessionRetry.item.id, first.item.id)
  assert.equal(hashRetry.item.accession, sourceItem.accession)
  assert.equal(repository.listSourceItems().length, 1)
  assert.throws(() => repository.appendSourceItem({ ...sourceItem, contentHash: 'not-a-hash' }), /contentHash/)
  const fetched = repository.markSourceItemFetched({
    id: first.item.id, contentHash: 'd'.repeat(64), fetchedAt: '2026-08-20T13:00:03.000Z',
  })
  assert.equal(fetched.fetchStatus, 'FETCHED')
  assert.equal(fetched.fetchedAt, '2026-08-20T13:00:03.000Z')
  const failed = repository.markSourceItemFailed(first.item.id, 'body unavailable')
  assert.equal(failed.fetchStatus, 'FAILED')
  assert.equal(failed.fetchError, 'body unavailable')
  assert.throws(() => repository.appendSourceItem({
    ...sourceItem, accession: '0001234567-26-000003', contentHash: null,
    filingUrl: 'https://www.sec.gov.evil.example/Archives/edgar/data/1234567/other.htm',
  }), /filingUrl/)
  assert.throws(() => repository.appendSourceItem({
    ...sourceItem, accession: '0001234567-26-000004', contentHash: null,
    filingUrl: 'https://user:password@www.sec.gov/Archives/edgar/data/1234567/other.htm',
  }), /filingUrl/)
})

test('event, opportunity, state change and outcome writes are idempotent and protected', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const source = repository.appendSourceItem(sourceItem).item
  const savedEvent = repository.appendCatalystEvent({ ...event, sourceItemId: source.id })
  const duplicateEvent = repository.appendCatalystEvent({
    ...event, sourceItemId: source.id, factsJson: '{"changed":true}',
  })
  const savedOpportunity = repository.createOpportunity(opportunity)
  const duplicateOpportunity = repository.createOpportunity({ ...opportunity, ticker: 'WRONG' })

  assert.equal(savedEvent.inserted, true)
  assert.equal(duplicateEvent.inserted, false)
  assert.equal(savedOpportunity.inserted, true)
  assert.equal(duplicateOpportunity.inserted, false)
  assert.equal(duplicateOpportunity.opportunity.ticker, 'ABCD')

  const targets = repository.listOpportunityMarketTargets()
  assert.equal(targets.length, 1)
  assert.equal(targets[0]?.eventAcceptedAt, timestamps.accepted)
  assert.equal(targets[0]?.eventObservedAt, timestamps.observed)
  const reference = repository.setOpportunityReferencePrice({
    opportunityId: opportunity.id,
    referencePrice: 42.5,
    referencePriceAt: '2026-08-20T12:55:00.000Z',
    recordedAt: '2026-08-20T13:00:03.000Z',
  })
  assert.equal(reference.inserted, true)
  assert.equal(reference.opportunity.referencePrice, 42.5)
  assert.equal(repository.setOpportunityReferencePrice({
    opportunityId: opportunity.id,
    referencePrice: 42.5,
    referencePriceAt: '2026-08-20T12:55:00.000Z',
    recordedAt: '2026-08-20T13:00:04.000Z',
  }).inserted, false)
  assert.throws(() => repository.setOpportunityReferencePrice({
    opportunityId: opportunity.id,
    referencePrice: 43,
    referencePriceAt: '2026-08-20T12:55:00.000Z',
    recordedAt: '2026-08-20T13:00:04.000Z',
  }), /immutable/)

  const stateInput: AppendOpportunityStateChangeInput = {
    id: 'state-1', opportunityId: opportunity.id, transitionKey: 'opportunity-1:QUALIFIED',
    fromLifecycle: null, toLifecycle: 'QUALIFIED', fromMarketState: null, toMarketState: 'PENDING_DATA',
    fromExtensionState: null, toExtensionState: 'UNKNOWN', trigger: 'RULE_EVALUATED',
    reason: 'clinical rule passed', marketDataAt: null, recordedAt: timestamps.extracted,
    ruleVersion: 'clinical-topline-v1', snapshotJson: '{"lifecycle":"QUALIFIED"}',
    snapshotSha256: 'c'.repeat(64),
  }
  const state = repository.appendStateChange(stateInput)
  const repeatedState = repository.appendStateChange({ ...stateInput, reason: 'retry' })
  assert.equal(state.inserted, true)
  assert.equal(repeatedState.inserted, false)

  const outcomeInput: AppendOpportunityOutcomeInput = {
    opportunityId: opportunity.id, horizon: '1D', status: 'PENDING', methodVersion: 'event-forward-v1',
    createdAt: timestamps.extracted,
  }
  const outcome = repository.appendOutcome(outcomeInput)
  const outcomeRetry = repository.appendOutcome({ ...outcomeInput, methodVersion: 'wrong' })
  assert.equal(outcome.inserted, true)
  assert.equal(outcomeRetry.inserted, false)
  assert.equal(repository.resolveOutcome({
    opportunityId: opportunity.id, horizon: '1D', resolvedAt: '2026-08-21T20:00:00.000Z',
    targetDataAt: '2026-08-21T19:55:00.000Z', returnPct: 8, spyAdjustedReturnPct: 5,
  }), true)
  assert.equal(repository.resolveOutcome({
    opportunityId: opportunity.id, horizon: '1D', resolvedAt: '2026-08-21T20:00:00.000Z',
    targetDataAt: '2026-08-21T19:55:00.000Z', returnPct: -99, spyAdjustedReturnPct: -99,
  }), false)

  assert.throws(() => database.prepare("UPDATE opportunity_state_changes SET reason = 'overwrite'").run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM opportunity_state_changes').run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM opportunity_outcomes').run(), /append-only/)
  assert.throws(() => database.prepare("UPDATE opportunity_outcomes SET return_pct = 99 WHERE opportunity_id = 'opportunity-1'").run(), /immutable/)
  assert.throws(() => database.prepare("UPDATE catalyst_events SET facts_json = '{}' WHERE id = 'event-1'").run(), /append-only/)
})
