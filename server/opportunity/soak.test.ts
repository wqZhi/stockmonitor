import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteOpportunityRepository } from '../db/opportunity-repository.ts'
import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import type { ClinicalReplayManifest } from './replay.ts'
import { replayClinicalManifest } from './replay.ts'
import { runRealTickerHistoricalSoak } from './soak.ts'

const eventAt = '2026-08-03T14:00:00.000Z'
const now = new Date('2026-08-12T21:00:00.000Z')

function bar(timestamp: string, close: number): MarketBar {
  return Object.freeze({ timestamp, open: close, high: close, low: close, close, volume: 100 })
}

function manifest(expectedQualified = true): ClinicalReplayManifest {
  return Object.freeze({
    version: 1,
    checkpoint: 'official-corpus-v1',
    items: Object.freeze([
      Object.freeze({
        sourceItem: Object.freeze({
          accession: '0001234567-26-000001',
          cik: '1234567',
          form: '8-K',
          acceptedAt: eventAt,
          observedAt: '2026-08-03T14:01:00.000Z',
          documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/abcd.htm',
          title: 'ABCD Phase 3 topline results',
          companyName: 'ABCD Therapeutics',
        }),
        ticker: 'ABCD',
        issuer: 'ABCD Therapeutics',
        sampleId: 'real-abcd-positive',
        text: 'ABCD announced positive topline results from its Phase 3 trial. The Phase 3 trial met its primary endpoint. The safety profile was consistent with prior studies.',
        expected: Object.freeze({
          qualified: expectedQualified,
          phase: 'PHASE_3',
          resultType: 'TOPLINE',
          primaryEndpoint: 'MET',
          safety: 'NO_EXPLICIT_NEW_SIGNAL',
        }),
      }),
      Object.freeze({
        sourceItem: Object.freeze({
          accession: '0001234568-26-000002',
          cik: '1234568',
          form: '8-K',
          acceptedAt: eventAt,
          observedAt: '2026-08-03T14:01:00.000Z',
          documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234568/000123456826000002/other.htm',
        }),
        ticker: 'OTHER',
        sampleId: 'other-negative',
        text: 'The company announced topline results from its Phase 3 trial. The trial did not meet its primary endpoint. Safety was consistent with prior studies.',
        expected: Object.freeze({ qualified: false }),
      }),
    ]),
  })
}

function bars(): BarsBySymbol {
  const dates = ['2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06', '2026-08-07', '2026-08-10']
  const candidate = [
    bar('2026-08-03T13:55:00.000Z', 100),
    bar('2026-08-03T15:00:00.000Z', 104),
    ...dates.map((date, index) => bar(`${date}T19:55:00.000Z`, 105 + index)),
  ]
  const spy = [
    bar('2026-08-03T13:55:00.000Z', 500),
    bar('2026-08-03T15:00:00.000Z', 501),
    ...dates.map((date, index) => bar(`${date}T19:55:00.000Z`, 502 + index)),
  ]
  return Object.freeze({ ABCD: Object.freeze(candidate), SPY: Object.freeze(spy) })
}

function repository(): SqliteOpportunityRepository {
  return new SqliteOpportunityRepository(openSignalDatabase(':memory:'))
}

test('runs one qualified real-ticker sample through replay and market outcomes idempotently', async () => {
  const calls: string[][] = []
  const result = await runRealTickerHistoricalSoak({
    repository: repository(),
    manifest: manifest(),
    sampleId: 'real-abcd-positive',
    tickerForCik: (cik) => cik === '0001234567' ? 'ABCD' : null,
    now,
    provider: {
      async getBars(symbols) {
        calls.push([...symbols])
        return {
          data: bars(),
          status: { id: 'alpaca', label: 'Historical test', ok: true, cadence: 'eod', message: 'ok' },
        }
      },
    },
  })

  assert.equal(result.sampleId, 'real-abcd-positive')
  assert.equal(result.ticker, 'ABCD')
  assert.equal(result.replay.status, 'COMPLETED')
  assert.equal(result.firstMarket.status, 'COMPLETED')
  assert.equal(result.firstMarket.opportunitiesActivated, 1)
  assert.equal(result.firstMarket.outcomesCreated, 4)
  assert.equal(result.firstMarket.outcomesResolved, 4)
  assert.equal(result.secondMarket.opportunitiesActivated, 0)
  assert.equal(result.secondMarket.opportunitiesUpdated, 0)
  assert.equal(result.secondMarket.outcomesCreated, 0)
  assert.equal(result.secondMarket.outcomesResolved, 0)
  assert.equal(result.opportunity.lifecycle, 'ACTIVE')
  assert.equal(result.opportunity.referencePrice, 100)
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ['RESOLVED', 'RESOLVED', 'RESOLVED', 'RESOLVED'])
  assert.deepEqual(calls, [['ABCD', 'SPY'], ['ABCD', 'SPY']])
  assert.ok(Object.isFrozen(result))
  assert.ok(Object.isFrozen(result.outcomes))
})

test('accepts an already completed isolated replay and keeps the market pass idempotent', async () => {
  const repo = repository()
  const config = {
    repository: repo,
    manifest: manifest(),
    sampleId: 'real-abcd-positive',
    tickerForCik: () => 'ABCD',
    now,
    provider: {
      async getBars() {
        return {
          data: bars(),
          status: { id: 'alpaca' as const, label: 'Historical test', ok: true, cadence: 'eod' as const, message: 'ok' },
        }
      },
    },
  }

  await runRealTickerHistoricalSoak(config)
  const repeated = await runRealTickerHistoricalSoak(config)
  assert.equal(repeated.replay.status, 'ALREADY_COMPLETED')
  assert.equal(repeated.firstMarket.outcomesCreated, 0)
  assert.equal(repeated.firstMarket.outcomesResolved, 0)
  assert.equal(repeated.secondMarket.outcomesCreated, 0)
  assert.equal(repeated.secondMarket.outcomesResolved, 0)
})

test('fails closed when the official CIK mapping differs from the reviewed manifest ticker', async () => {
  await assert.rejects(runRealTickerHistoricalSoak({
    repository: repository(), manifest: manifest(), sampleId: 'real-abcd-positive',
    tickerForCik: () => 'WRONG', now,
    provider: { async getBars() { throw new Error('must not fetch') } },
  }), /CIK mapping ticker WRONG does not match manifest ticker ABCD/)
})

test('requires exactly one explicitly qualified sample', async () => {
  const base = manifest()
  await assert.rejects(runRealTickerHistoricalSoak({
    repository: repository(), manifest: base, sampleId: 'missing', tickerForCik: () => 'ABCD', now,
    provider: { async getBars() { throw new Error('must not fetch') } },
  }), /sampleId must match exactly one manifest item/)

  await assert.rejects(runRealTickerHistoricalSoak({
    repository: repository(), manifest: manifest(false), sampleId: 'real-abcd-positive',
    tickerForCik: () => 'ABCD', now,
    provider: { async getBars() { throw new Error('must not fetch') } },
  }), /sample must have expected.qualified=true/)

  const duplicate: ClinicalReplayManifest = Object.freeze({
    ...base,
    items: Object.freeze([base.items[0]!, base.items[0]!]),
  })
  await assert.rejects(runRealTickerHistoricalSoak({
    repository: repository(), manifest: duplicate, sampleId: 'real-abcd-positive',
    tickerForCik: () => 'ABCD', now,
    provider: { async getBars() { throw new Error('must not fetch') } },
  }), /sampleId must match exactly one manifest item/)
})

test('rejects a contaminated soak repository before requesting market data', async () => {
  const repo = repository()
  const base = manifest()
  const extraItem = Object.freeze({
    ...base.items[0]!,
    sampleId: 'extra-positive',
    ticker: 'OTHER',
    issuer: 'Other Therapeutics',
    sourceItem: Object.freeze({
      ...base.items[0]!.sourceItem,
      accession: '0001234568-26-000003',
      cik: '1234568',
      documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234568/000123456826000003/other.htm',
    }),
  })
  replayClinicalManifest(repo, Object.freeze({
    version: 1,
    checkpoint: 'extra-qualified-v1',
    items: Object.freeze([extraItem]),
  }), { now })

  await assert.rejects(runRealTickerHistoricalSoak({
    repository: repo,
    manifest: base,
    sampleId: 'real-abcd-positive',
    tickerForCik: () => 'ABCD',
    now,
    provider: { async getBars() { throw new Error('must not fetch') } },
  }), /isolated soak repository must contain only the selected opportunity/)
})

test('does not reuse an old completed checkpoint after the reviewed sample changes', async () => {
  const repo = repository()
  const config = {
    repository: repo,
    manifest: manifest(),
    sampleId: 'real-abcd-positive',
    tickerForCik: () => 'ABCD',
    now,
    provider: {
      async getBars() {
        return {
          data: bars(),
          status: { id: 'alpaca' as const, label: 'Historical test', ok: true, cadence: 'eod' as const, message: 'ok' },
        }
      },
    },
  }
  await runRealTickerHistoricalSoak(config)
  const changed: ClinicalReplayManifest = Object.freeze({
    ...config.manifest,
    items: Object.freeze([{ ...config.manifest.items[0]!, text: `${config.manifest.items[0]!.text} changed` }]),
  })

  const repeated = await runRealTickerHistoricalSoak({ ...config, manifest: changed })
  assert.equal(repeated.replay.status, 'COMPLETED')
})
