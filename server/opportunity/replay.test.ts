import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteOpportunityRepository } from '../db/opportunity-repository.ts'
import { parseClinicalReplayManifest, replayClinicalManifest, type ClinicalReplayManifest } from './replay.ts'

const observedAt = '2026-08-20T15:00:00.000Z'
const assessedAt = '2026-08-20T15:01:00.000Z'

function item(accession: string, text: string, overrides: Record<string, unknown> = {}) {
  return {
    sourceItem: {
      accession,
      cik: '1234567',
      form: '8-K',
      acceptedAt: '2026-08-20T14:58:10.000Z',
      observedAt,
      documentUrl: `https://www.sec.gov/Archives/edgar/data/1234567/${accession.replaceAll('-', '')}/doc-${accession}.htm`,
      title: 'Clinical update',
      companyName: 'ABCD Therapeutics, Inc.',
    },
    ticker: 'ABCD',
    issuer: 'ABCD Therapeutics, Inc.',
    text,
    ...overrides,
  }
}

const manifest: ClinicalReplayManifest = Object.freeze({
  version: 1,
  checkpoint: 'fixture-v1',
  items: Object.freeze([
    item('0001234567-26-000001', 'The Phase 3 topline trial met its primary endpoint with no new safety signal. Trial ID: NCT01234567.'),
    item('0001234567-26-000002', 'The Phase 3 topline trial did not meet its primary endpoint.'),
    item('0001234567-26-000003', 'The Phase 2/3 topline trial met its primary endpoint.'),
  ]),
})

test('replays clinical fixtures into an auditable, fail-closed ledger', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)

  const first = replayClinicalManifest(repository, manifest, { now: assessedAt })
  assert.equal(first.status, 'COMPLETED')
  assert.equal(first.itemsSeen, 3)
  assert.equal(first.itemsFetched, 3)
  assert.equal(first.itemsFailed, 0)
  assert.equal(first.qualified, 1)
  assert.equal(first.opportunitiesCreated, 1)
  assert.equal(repository.listSourceItems().length, 3)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM catalyst_events').get()?.count, 3)
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM opportunities WHERE lifecycle = 'QUALIFIED'").get()?.count, 1)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunity_state_changes').get()?.count, 1)

  const second = replayClinicalManifest(repository, manifest, { now: assessedAt })
  assert.equal(second.status, 'ALREADY_COMPLETED')
  assert.equal(repository.listSourceItems().length, 3)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM catalyst_events').get()?.count, 3)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 1)
})

test('failed fixture leaves checkpoint unchanged and can be retried without duplicate rows', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const broken: ClinicalReplayManifest = Object.freeze({
    ...manifest,
    checkpoint: 'fixture-with-error',
    items: Object.freeze([...manifest.items, item('0001234567-26-000004', '')]),
  })

  const failed = replayClinicalManifest(repository, broken, { now: assessedAt })
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.itemsFailed, 1)
  assert.equal(repository.getLatestCheckpoint('SEC'), null)

  const repaired: ClinicalReplayManifest = Object.freeze({
    ...broken,
    items: Object.freeze(broken.items.slice(0, -1)),
  })
  const retried = replayClinicalManifest(repository, repaired, { now: assessedAt })
  assert.equal(retried.status, 'COMPLETED')
  assert.equal(repository.getLatestCheckpoint('SEC'), 'fixture-with-error')
  assert.equal(repository.listSourceItems().length, 4)
  assert.equal(repository.listSourceItems().find((source) => source.accession.endsWith('000004'))?.fetchStatus, 'FAILED')
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 1)
})

test('does not promote an unverified source or an item without a ticker', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const constrained: ClinicalReplayManifest = Object.freeze({
    version: 1,
    checkpoint: 'fixture-identity',
    items: Object.freeze([
      item('0001234567-26-000005', 'The Phase 3 topline trial met its primary endpoint with no new safety signal.', { sourceVerified: false }),
      item('0001234567-26-000006', 'The Phase 3 topline trial met its primary endpoint with no new safety signal.', { ticker: null }),
    ]),
  })

  const result = replayClinicalManifest(repository, constrained, { now: assessedAt })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.qualified, 0)
  assert.equal(result.opportunitiesCreated, 0)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 0)
})

test('reports reviewed corpus labels without changing replay qualification', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const annotated: ClinicalReplayManifest = Object.freeze({
    version: 1,
    checkpoint: 'fixture-annotated',
    items: Object.freeze([
      item(
        '0001234567-26-000007',
        'The Phase 3 topline trial met its primary endpoint with no new safety signal.',
        {
          sampleId: 'positive-001',
          evidenceExcerpt: 'Phase 3 topline trial met its primary endpoint',
          expected: {
            qualified: true,
            phase: 'PHASE_3',
            resultType: 'TOPLINE',
            primaryEndpoint: 'MET',
            safety: 'NO_EXPLICIT_NEW_SIGNAL',
          },
        },
      ),
      item(
        '0001234567-26-000008',
        'The Phase 3 topline trial did not meet its primary endpoint.',
        {
          sampleId: 'negative-001',
          evidenceExcerpt: 'Phase 3 topline trial did not meet its primary endpoint',
          expected: {
            qualified: false,
            phase: 'PHASE_3',
            resultType: 'TOPLINE',
            primaryEndpoint: 'NOT_MET',
            safety: 'UNCLEAR',
          },
        },
      ),
      item(
        '0001234567-26-000009',
        'The Phase 2/3 topline trial met its primary endpoint.',
        {
          sampleId: 'ambiguous-001',
          evidenceExcerpt: 'Phase 2/3 topline trial met its primary endpoint',
          expected: {
            qualified: false,
            phase: 'UNCLEAR',
            resultType: 'TOPLINE',
            primaryEndpoint: 'MET',
            safety: 'UNCLEAR',
          },
        },
      ),
    ]),
  })

  const result = replayClinicalManifest(repository, annotated, { now: assessedAt })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.expectationsReviewed, 3)
  assert.deepEqual(result.expectationMismatches, [])
  assert.equal(result.qualified, 1)
})

test('keeps corpus mismatches auditable and rejects unsupported annotations', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const mismatched: ClinicalReplayManifest = Object.freeze({
    version: 1,
    checkpoint: 'fixture-mismatch',
    items: Object.freeze([
      item(
        '0001234567-26-000010',
        'The Phase 3 topline trial met its primary endpoint with no new safety signal.',
        {
          sampleId: 'wrong-label-001',
          expected: { qualified: true, phase: 'PHASE_2B' },
        },
      ),
    ]),
  })

  const result = replayClinicalManifest(repository, mismatched, { now: assessedAt })
  assert.deepEqual(result.expectationMismatches, ['wrong-label-001:phase'])

  assert.throws(() => parseClinicalReplayManifest({
    version: 1,
    checkpoint: 'bad-annotation',
    items: [item('0001234567-26-000011', 'Phase 3 topline trial met its primary endpoint.', {
      evidenceExcerpt: 'not present in text',
    })],
  }), /evidenceExcerpt must be contained in text/)
  assert.throws(() => parseClinicalReplayManifest({
    version: 1,
    checkpoint: 'bad-annotation-enum',
    items: [item('0001234567-26-000012', 'Phase 3 topline trial met its primary endpoint.', {
      expected: { qualified: true, phase: 'PHASE_9' },
    })],
  }), /expected\.phase is invalid/)
  assert.throws(() => parseClinicalReplayManifest({
    version: 1,
    checkpoint: 'bad-annotation-extra-key',
    items: [item('0001234567-26-000013', 'Phase 3 topline trial met its primary endpoint.', {
      expected: { qualified: true, primaryEndpont: 'MET' },
    })],
  }), /expected\.primaryEndpont is not supported/)
})

test('acceptance replay corpus covers 40 entries with fail-closed promotion and idempotent rerun', () => {
  const manifest = parseClinicalReplayManifest(JSON.parse(
    readFileSync('fixtures/opportunity-radar/clinical-replay-acceptance.synthetic.json', 'utf8'),
  ) as unknown)
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)

  const first = replayClinicalManifest(repository, manifest, { now: assessedAt })
  assert.equal(first.status, 'COMPLETED')
  assert.equal(first.itemsSeen, 40)
  assert.equal(first.itemsFetched, 40)
  assert.equal(first.itemsFailed, 0)
  assert.equal(first.qualified, 17)
  assert.equal(first.disqualified, 23)
  assert.equal(first.opportunitiesCreated, 17)
  assert.equal(first.duplicateSourceItems, 0)
  assert.equal(first.duplicateEvents, 0)
  assert.deepEqual(first.errors, [])
  assert.equal(repository.listSourceItems().length, 40)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM catalyst_events').get()?.count, 40)
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM opportunities WHERE lifecycle = 'QUALIFIED'").get()?.count, 17)
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM catalyst_events WHERE extraction_status = 'VERIFIED'").get()?.count, 17)
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM catalyst_events WHERE extraction_status <> 'VERIFIED'").get()?.count, 23)

  const second = replayClinicalManifest(repository, manifest, { now: assessedAt })
  assert.equal(second.status, 'ALREADY_COMPLETED')
  assert.equal(repository.listSourceItems().length, 40)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM catalyst_events').get()?.count, 40)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 17)
})

test('official SEC excerpt corpus covers 30 reviewed filings with zero label drift', () => {
  const manifestPaths = [
    'fixtures/opportunity-radar/clinical-replay-sec-official.seed.json',
    'fixtures/opportunity-radar/clinical-replay-sec-official-expansion.json',
    'fixtures/opportunity-radar/clinical-replay-sec-official-expansion-2.json',
  ]
  const manifests = manifestPaths.map((path) => parseClinicalReplayManifest(JSON.parse(readFileSync(path, 'utf8')) as unknown))
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)

  const summaries = manifests.map((manifest) => replayClinicalManifest(repository, manifest, { now: assessedAt }))
  assert.equal(summaries.reduce((sum, summary) => sum + summary.itemsSeen, 0), 30)
  assert.equal(summaries.reduce((sum, summary) => sum + summary.itemsFetched, 0), 30)
  assert.equal(summaries.reduce((sum, summary) => sum + summary.qualified, 0), 15)
  assert.equal(summaries.reduce((sum, summary) => sum + summary.expectationsReviewed, 0), 30)
  assert.deepEqual(summaries.flatMap((summary) => summary.expectationMismatches), [])
  assert.equal(repository.listSourceItems().length, 30)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM catalyst_events').get()?.count, 30)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 15)

  for (const manifest of manifests) {
    assert.equal(replayClinicalManifest(repository, manifest, { now: assessedAt }).status, 'ALREADY_COMPLETED')
  }
  assert.equal(repository.listSourceItems().length, 30)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM catalyst_events').get()?.count, 30)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 15)
})
