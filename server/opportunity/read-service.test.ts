import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteOpportunityRepository } from '../db/opportunity-repository.ts'
import { OpportunityRadarService } from './read-service.ts'

function seed(database: ReturnType<typeof openSignalDatabase>, id: string, updatedAt: string, marketState = 'CONFIRMING', lifecycle: 'ACTIVE' | 'CLOSED' = 'ACTIVE') {
  const ordinal = id.at(-1) ?? '1'
  const accession = `0001234567-26-${ordinal.padStart(6, '0')}`
  database.prepare(`INSERT INTO catalyst_source_items (
    source, accession, cik, ticker, form, accepted_at, observed_at, filing_url, exhibit_url,
    content_hash, fetch_status, fetched_at, metadata_json, created_at
  ) VALUES ('SEC', ?, '0001234567', 'ABCD', '8-K', ?, ?, ?, ?, ?, 'FETCHED', ?, '{}', ?)`)
    .run(accession, '2026-08-20T12:59:00.000Z', '2026-08-20T13:00:00.000Z',
      `https://www.sec.gov/Archives/edgar/data/1234567/${accession.replaceAll('-', '')}/filing.htm`,
      `https://www.sec.gov/Archives/edgar/data/1234567/${accession.replaceAll('-', '')}/ex991.htm`,
      ordinal.repeat(64), '2026-08-20T13:00:01.000Z', '2026-08-20T13:00:00.000Z')
  const sourceId = Number(database.prepare('SELECT last_insert_rowid() AS id').get()?.id)
  database.prepare(`INSERT INTO catalyst_events (
    id, source_item_id, event_type, facts_json, evidence_json, extraction_status, direction,
    materiality, rule_version, rule_snapshot_json, snapshot_sha256, extracted_at, created_at
  ) VALUES (?, ?, 'CLINICAL_TOPLINE', ?, ?, 'VERIFIED', 'POSITIVE', 'HIGH',
    'clinical-topline-v1', '{}', ?, ?, ?)`)
    .run(`event-${id}`, sourceId,
      '{"phase":"PHASE_3","resultType":"TOPLINE","primaryEndpoint":"MET","safety":"NO_EXPLICIT_NEW_SIGNAL","productName":"Drug X","unknownSecret":"omit"}',
      '[{"fact":"primaryEndpoint","excerpt":"The primary endpoint was met.","sourceUrl":"https://www.sec.gov/Archives/example"}]',
      'c'.repeat(64), updatedAt, updatedAt)
  database.prepare(`INSERT INTO opportunities (
    id, event_id, ticker, issuer, lifecycle, market_state, extension_state, close_reason, reference_price,
    reference_price_at, opened_at, updated_at, expires_at, created_at
  ) VALUES (?, ?, 'ABCD', 'ABCD Therapeutics', ?, ?, 'MOVING', ?, 42.5,
    '2026-08-20T12:55:00.000Z', '2026-08-20T13:00:00.000Z', ?, '2026-08-27T20:00:00.000Z', ?)`)
    .run(id, `event-${id}`, lifecycle, marketState, lifecycle === 'CLOSED' ? 'EXPIRED' : null, updatedAt, updatedAt)
  database.prepare(`INSERT INTO opportunity_state_changes (
    id, opportunity_id, transition_key, from_lifecycle, to_lifecycle, from_market_state,
    to_market_state, from_extension_state, to_extension_state, trigger, reason, market_data_at,
    recorded_at, rule_version, snapshot_json, snapshot_sha256
  ) VALUES (?, ?, ?, 'QUALIFIED', 'ACTIVE', 'PENDING_DATA', ?, 'UNKNOWN', 'MOVING',
    'MARKET_REACTION', 'relative move', '2026-08-20T19:45:00.000Z', ?, 'opportunity-market-v1', ?, ?)`)
    .run(`state-${id}`, id, `${id}:market`, marketState, updatedAt,
      '{"assessment":{"currentPrice":45.25,"currentPriceAt":"2026-08-20T19:45:00.000Z","candidateReturnPct":6.47,"spyAdjustedReturnPct":4.2,"freshness":"CURRENT","private":"omit"},"providerStatus":{"token":"omit"}}',
      'd'.repeat(64))
  database.prepare(`INSERT INTO opportunity_outcomes (
    opportunity_id, horizon, status, resolved_at, target_data_at, return_pct,
    spy_adjusted_return_pct, method_version, created_at
  ) VALUES (?, '1H', 'RESOLVED', ?, ?, 6.47, 4.2, 'event-forward-v1', ?)`)
    .run(id, updatedAt, '2026-08-20T19:45:00.000Z', updatedAt)
}

test('status and keyset list are stable, filter market state, and never expose raw JSON or hashes', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z')
  seed(database, 'opportunity-2', '2026-08-20T20:01:00.000Z', 'DELAYED')
  seed(database, 'opportunity-closed', '2026-08-20T19:58:00.000Z', 'CONFIRMED', 'CLOSED')
  database.prepare(`INSERT INTO opportunity_feedback (request_id, opportunity_id, rating, created_at)
    VALUES ('550e8400-e29b-41d4-a716-446655440010', 'opportunity-1', 'USEFUL', '2026-08-20T20:02:00.000Z'),
      ('550e8400-e29b-41d4-a716-446655440011', 'opportunity-2', 'NOISY', '2026-08-20T20:02:00.000Z'),
      ('550e8400-e29b-41d4-a716-446655440012', 'opportunity-2', 'MISLEADING', '2026-08-20T20:02:00.000Z')`).run()
  database.prepare(`INSERT INTO opportunity_outcomes
    (opportunity_id, horizon, status, method_version, created_at)
    VALUES ('opportunity-1', '5D', 'PENDING', 'event-forward-v1', '2026-08-20T20:02:00.000Z')`).run()
  database.prepare(`INSERT INTO catalyst_ingestion_runs (
    id, source, checkpoint_before, checkpoint_after, started_at, completed_at, status,
    items_seen, items_fetched, items_failed, created_at
  ) VALUES ('run-1', 'SEC', 'before', 'after', ?, ?, 'COMPLETED', 2, 2, 0, ?)`)
    .run('2026-08-20T19:59:00.000Z', '2026-08-20T20:02:00.000Z', '2026-08-20T19:59:00.000Z')
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))

  const status = service.getStatus('2026-08-20T20:03:00.000Z')
  assert.equal(status.mode, 'SHADOW')
  assert.equal(status.health, 'READY')
  assert.equal(status.generatedAt, '2026-08-20T20:03:00.000Z')
  assert.equal(status.activeCount, 2)
  assert.equal(status.closedCount, 1)
  assert.deepEqual(status.feedbackCounts, { useful: 1, noisy: 1, misleading: 1 })
  assert.deepEqual(status.outcomeCounts, { pending: 1, resolved: 3 })
  assert.deepEqual(status.capabilities, {
    clinicalCatalyst: true, delayedMarketData: true,
    trendOpportunity: false, marketFirst: false, ir: false, fda: false, news: false, notification: false,
  })
  assert.deepEqual(status.scanScope.forms, ['8-K', '6-K'])
  assert.equal(status.sec.lastSuccessAt, '2026-08-20T20:02:00.000Z')
  assert.equal(status.market.cadence, 'delayed-15m')
  assert.equal(status.delayedCount, 1)
  assert.equal(status.missingMarketDataCount, 0)
  database.prepare(`INSERT INTO catalyst_ingestion_runs (
    id, source, checkpoint_before, started_at, status, created_at
  ) VALUES ('run-2', 'SEC', 'running', ?, 'RUNNING', ?)`)
    .run('2026-08-20T20:02:30.000Z', '2026-08-20T20:02:30.000Z')
  assert.equal(service.getStatus('2026-08-20T20:03:00.000Z').health, 'READY')
  const first = service.list({ lifecycle: 'ACTIVE', limit: 1 })
  assert.equal(first.items[0]?.id, 'opportunity-2')
  assert.equal(first.items[0]?.phase, 'PHASE_3')
  assert.equal(first.items[0]?.opportunityType, 'CLINICAL_CATALYST')
  assert.equal(first.items[0]?.entryState, 'MOVING')
  assert.equal(first.items[0]?.currentPrice, 45.25)
  assert.equal(first.items[0]?.freshness, 'CURRENT')
  assert.equal(first.items[0]?.uncertainty, 'MARKET_DATA_DELAYED')
  assert.ok(first.nextCursor)
  seed(database, 'opportunity-3', '2026-08-20T20:02:30.000Z')
  const second = service.list({ lifecycle: 'ACTIVE', limit: 1, cursor: first.nextCursor })
  assert.equal(second.items[0]?.id, 'opportunity-1')
  assert.equal(second.nextCursor, null)
  assert.deepEqual(service.list({ lifecycle: 'ACTIVE', marketState: 'DELAYED', limit: 10 }).items.map((item) => item.id), ['opportunity-2'])
  const closed = service.list({ lifecycle: 'CLOSED', limit: 10 })
  assert.equal(closed.items[0]?.lifecycle, 'CLOSED')
  assert.equal(closed.items[0]?.opportunityType, 'CLINICAL_CATALYST')
  assert.equal(service.getDetail('opportunity-closed')?.lifecycle, 'CLOSED')
  assert.doesNotMatch(JSON.stringify(first), /snapshot|sha256|unknownSecret|token/)
  assert.throws(() => service.list({ lifecycle: 'ACTIVE', limit: 101 }), /limit/)
  assert.throws(() => service.list({ lifecycle: 'ACTIVE', limit: 10, cursor: 'forged' }), /cursor/)
})

test('detail fails closed when a corrupted source URL is not an official SEC URL', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z')
  database.exec('PRAGMA ignore_check_constraints = ON')
  database.prepare("UPDATE catalyst_source_items SET filing_url = 'https://sec.example.evil/filing'").run()
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))

  assert.throws(() => service.getDetail('opportunity-1'), /official SEC URL/)
})

test('non-current snapshots force delayed and unknown presentation states', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z', 'CONFIRMING')
  database.exec('DROP TRIGGER trg_opportunity_state_changes_no_update')
  database.prepare(`UPDATE opportunity_state_changes SET snapshot_json = ?`).run(
    '{"assessment":{"currentPrice":45.25,"currentPriceAt":"2026-08-20T19:45:00.000Z","candidateReturnPct":6.47,"spyReturnPct":1,"spyAdjustedReturnPct":5.47,"freshness":"DELAYED"}}',
  )
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))

  const item = service.list({ lifecycle: 'ACTIVE', limit: 10 }).items[0]
  assert.equal(item?.freshness, 'DELAYED')
  assert.equal(item?.marketState, 'DELAYED')
  assert.equal(item?.extensionState, 'UNKNOWN')
  assert.equal(item?.entryState, 'UNKNOWN')
})

test('current extension state maps conservatively to public entry state', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z', 'CONFIRMING')
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))
  assert.equal(service.list({ lifecycle: 'ACTIVE', limit: 10 }).items[0]?.entryState, 'MOVING')
})

test('detail exposes official SEC evidence, latest safe market snapshot, outcomes and timeline', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z')
  database.prepare(`INSERT INTO opportunity_state_changes (
    id, opportunity_id, transition_key, from_lifecycle, to_lifecycle, from_market_state,
    to_market_state, from_extension_state, to_extension_state, trigger, reason,
    recorded_at, rule_version, snapshot_json, snapshot_sha256
  ) VALUES ('clinical-1', 'opportunity-1', 'opportunity-1:clinical', 'VERIFIED', 'QUALIFIED',
    'PENDING_DATA', 'PENDING_DATA', 'UNKNOWN', 'UNKNOWN', 'CLINICAL_RULE', 'qualified',
    '2026-08-20T19:59:00.000Z', 'clinical-topline-v1', ?, ?)`)
    .run('{"decision":{"reasons":["PRIMARY_ENDPOINT_MET","SOURCE_VERIFIED"]},"private":"omit"}', 'e'.repeat(64))
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))

  const detail = service.getDetail('opportunity-1')
  assert.equal(detail?.source.filingUrl.startsWith('https://www.sec.gov/'), true)
  assert.equal(detail?.facts.phase, 'PHASE_3')
  assert.equal(detail?.evidence[0]?.excerpt, 'The primary endpoint was met.')
  assert.equal(detail?.market?.currentPrice, 45.25)
  assert.equal(detail?.outcomes[0]?.horizon, '1H')
  assert.deepEqual(detail?.timeline.map((item) => item.trigger), ['CLINICAL_RULE', 'MARKET_REACTION'])
  assert.deepEqual(detail?.qualificationReasons, ['PRIMARY_ENDPOINT_MET', 'SOURCE_VERIFIED'])
  assert.doesNotMatch(JSON.stringify(detail), /private|token|sha256|snapshotJson|factsJson/)
})

test('malformed stored JSON degrades individual sections instead of failing the detail', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z')
  database.exec('DROP TRIGGER trg_catalyst_events_no_update')
  database.prepare("UPDATE catalyst_events SET facts_json = '[]', evidence_json = '{}'").run()
  database.exec('DROP TRIGGER trg_opportunity_state_changes_no_update')
  database.prepare("UPDATE opportunity_state_changes SET snapshot_json = '[]'").run()
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))

  const detail = service.getDetail('opportunity-1')
  assert.deepEqual(detail?.facts, {})
  assert.deepEqual(detail?.evidence, [])
  assert.equal(detail?.market, null)
  assert.deepEqual(detail?.degradedSections, ['FACTS', 'EVIDENCE', 'MARKET'])
})

test('feedback is append-only, idempotent by request id, and conflicts on different content', () => {
  const database = openSignalDatabase(':memory:')
  seed(database, 'opportunity-1', '2026-08-20T20:00:00.000Z')
  const service = new OpportunityRadarService(new SqliteOpportunityRepository(database))
  const input = {
    requestId: '550e8400-e29b-41d4-a716-446655440000', opportunityId: 'opportunity-1',
    rating: 'USEFUL' as const, createdAt: '2026-08-20T20:05:00.000Z',
  }

  assert.equal(service.appendFeedback(input).inserted, true)
  const retried = service.appendFeedback({ ...input, createdAt: '2026-08-20T20:06:00.000Z' })
  assert.equal(retried.inserted, false)
  assert.equal(retried.feedback.createdAt, input.createdAt)
  assert.throws(() => service.appendFeedback({ ...input, rating: 'NOISY' }), /requestId/)
  assert.throws(() => service.appendFeedback({ ...input, requestId: 'not-uuid' }), /requestId/)
  assert.throws(() => service.appendFeedback({ ...input, requestId: '550e8400-e29b-41d4-a716-446655440001', rating: 'BAD' as never }), /rating/)
  assert.throws(() => database.prepare("UPDATE opportunity_feedback SET rating = 'MISLEADING'").run(), /append-only/)
})
