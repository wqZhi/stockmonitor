import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../database.ts'
import { applyOpportunityFeedbackMigration } from './v17-opportunity-feedback.ts'

test('v17 creates an append-only feedback ledger idempotently', () => {
  const database = openSignalDatabase(':memory:')
  applyOpportunityFeedbackMigration(database)

  database.exec(`
    INSERT INTO catalyst_source_items (
      source, accession, cik, ticker, form, accepted_at, observed_at, filing_url,
      content_hash, fetch_status, metadata_json, created_at
    ) VALUES ('SEC', '0001234567-26-000001', '1234567', 'ABCD', '8-K',
      '2026-08-20T12:59:00.000Z', '2026-08-20T13:00:00.000Z',
      'https://www.sec.gov/Archives/edgar/data/1234567/filing.htm',
      '${'a'.repeat(64)}', 'FETCHED', '{}', '2026-08-20T13:00:00.000Z');
    INSERT INTO catalyst_events (
      id, source_item_id, event_type, facts_json, evidence_json, extraction_status,
      direction, materiality, rule_version, rule_snapshot_json, snapshot_sha256,
      extracted_at, created_at
    ) VALUES ('event-1', 1, 'CLINICAL_TOPLINE', '{}', '[]', 'VERIFIED', 'POSITIVE',
      'HIGH', 'clinical-topline-v1', '{}', '${'b'.repeat(64)}',
      '2026-08-20T13:00:01.000Z', '2026-08-20T13:00:01.000Z');
    INSERT INTO opportunities (
      id, event_id, ticker, issuer, lifecycle, market_state, extension_state,
      opened_at, updated_at, created_at
    ) VALUES ('opportunity-1', 'event-1', 'ABCD', 'ABCD Therapeutics', 'ACTIVE',
      'PENDING_DATA', 'UNKNOWN', '2026-08-20T13:00:01.000Z',
      '2026-08-20T13:00:01.000Z', '2026-08-20T13:00:01.000Z');
    INSERT INTO opportunity_feedback (request_id, opportunity_id, rating, created_at)
    VALUES ('550e8400-e29b-41d4-a716-446655440000', 'opportunity-1', 'USEFUL',
      '2026-08-20T13:01:00.000Z');
  `)

  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 17').get()?.count, 1)
  assert.throws(() => database.prepare("UPDATE opportunity_feedback SET rating = 'NOISY'").run(), /append-only/)
  assert.throws(() => database.prepare('DELETE FROM opportunity_feedback').run(), /append-only/)
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
})
