import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import {
  SqliteOpportunityRepository,
  type AppendCatalystEventInput,
  type AppendSourceItemInput,
} from '../db/opportunity-repository.ts'
import type { BarsBySymbol, MarketBar, ProviderResult } from '../providers/types.ts'
import { runOpportunityMarketCycle, type OpportunityMarketBarsProvider } from './market-worker.ts'

const eventAt = '2026-08-20T12:00:00.000Z'
const now = new Date('2026-08-20T15:00:00.000Z')
const expectedProviderEnd = new Date(now.getTime() - (15 * 60 * 1_000) - 1_000)

function bar(timestamp: string, close: number): MarketBar {
  return { timestamp, open: close, high: close, low: close, close, volume: 100 }
}

function status(ok = true): ProviderResult<BarsBySymbol>['status'] {
  return {
    id: 'alpaca', label: 'Alpaca test', ok, cadence: 'eod', message: ok ? 'ok' : 'missing data',
  }
}

function createRepository(): SqliteOpportunityRepository {
  const repository = new SqliteOpportunityRepository(openSignalDatabase(':memory:'))
  const source: AppendSourceItemInput = {
    source: 'SEC', accession: '0001234567-26-000001', cik: '1234567', ticker: 'ABCD', form: '8-K',
    acceptedAt: eventAt, observedAt: '2026-08-20T12:01:00.000Z',
    filingUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/abcd.htm',
    exhibitUrl: null, contentHash: 'a'.repeat(64), fetchStatus: 'FETCHED', metadataJson: '{}', createdAt: eventAt,
  }
  const sourceRow = repository.appendSourceItem(source).item
  const event: AppendCatalystEventInput = {
    id: 'event-1', sourceItemId: sourceRow.id, eventType: 'CLINICAL_TOPLINE',
    factsJson: '{}', evidenceJson: '[]', extractionStatus: 'VERIFIED', direction: 'POSITIVE', materiality: 'HIGH',
    ruleVersion: 'clinical-topline-v1', ruleSnapshotJson: '{}', snapshotSha256: 'b'.repeat(64),
    extractedAt: eventAt, createdAt: eventAt,
  }
  repository.appendCatalystEvent(event)
  repository.createOpportunity({
    id: 'opportunity-1', eventId: 'event-1', ticker: 'ABCD', issuer: 'ABCD Therapeutics',
    lifecycle: 'QUALIFIED', marketState: 'PENDING_DATA', extensionState: 'UNKNOWN',
    referencePrice: null, referencePriceAt: null, openedAt: eventAt, updatedAt: eventAt,
    expiresAt: '2026-08-27T12:00:00.000Z',
  })
  repository.appendStateChange({
    id: 'state-qualified', opportunityId: 'opportunity-1', transitionKey: 'opportunity-1:QUALIFIED',
    fromLifecycle: null, toLifecycle: 'QUALIFIED', fromMarketState: null, toMarketState: 'PENDING_DATA',
    fromExtensionState: null, toExtensionState: 'UNKNOWN', trigger: 'CLINICAL_RULE', reason: 'qualified',
    marketDataAt: null, recordedAt: eventAt, ruleVersion: 'clinical-topline-v1', snapshotJson: '{}', snapshotSha256: 'c'.repeat(64),
  })
  return repository
}

function providerFor(data: BarsBySymbol, providerStatus = status()): OpportunityMarketBarsProvider {
  return {
    async getBars(symbols, timeframe, start, end) {
      assert.deepEqual(symbols, ['ABCD', 'SPY'])
      assert.equal(timeframe, '5Min')
      assert.ok(start.getTime() < Date.parse(eventAt))
      assert.equal(end.toISOString(), expectedProviderEnd.toISOString())
      return { data, status: providerStatus }
    },
  }
}

test('activates qualified opportunities, records reference price, state, and placeholders idempotently', async () => {
  const repository = createRepository()
  const bars: BarsBySymbol = {
    ABCD: [
      bar('2026-08-19T19:55:00.000Z', 100),
      bar('2026-08-20T14:30:00.000Z', 103),
      bar('2026-08-20T14:35:00.000Z', 103),
      bar('2026-08-20T14:40:00.000Z', 103),
    ],
    SPY: [
      bar('2026-08-19T19:55:00.000Z', 500),
      bar('2026-08-20T14:30:00.000Z', 502),
      bar('2026-08-20T14:35:00.000Z', 502),
      bar('2026-08-20T14:40:00.000Z', 502),
    ],
  }

  const first = await runOpportunityMarketCycle({ repository, provider: providerFor(bars), now: () => now })
  assert.equal(first.status, 'COMPLETED')
  assert.equal(first.opportunitiesSeen, 1)
  assert.equal(first.opportunitiesActivated, 1)
  assert.equal(first.opportunitiesUpdated, 1)
  assert.equal(first.outcomesCreated, 4)
  assert.equal(first.outcomesResolved, 1)
  assert.deepEqual(first.errors, [])
  const opportunity = repository.findOpportunityById('opportunity-1')
  assert.equal(opportunity?.lifecycle, 'ACTIVE')
  assert.equal(opportunity?.marketState, 'DELAYED')
  assert.equal(opportunity?.extensionState, 'UNKNOWN')
  assert.equal(opportunity?.referencePrice, 100)
  assert.equal(repository.listOutcomes('opportunity-1').length, 4)

  const second = await runOpportunityMarketCycle({ repository, provider: providerFor(bars), now: () => now })
  assert.equal(second.opportunitiesActivated, 0)
  assert.equal(second.opportunitiesUpdated, 0)
  assert.equal(second.outcomesCreated, 0)
  assert.equal(second.outcomesResolved, 0)
})

test('keeps the opportunity visibly delayed when the provider has no usable data', async () => {
  const repository = createRepository()
  const result = await runOpportunityMarketCycle({
    repository,
    provider: providerFor({}, status(false)),
    now: () => now,
  })
  assert.equal(result.status, 'DEGRADED')
  assert.equal(result.delayed, 1)
  assert.equal(result.missing, 1)
  assert.equal(repository.findOpportunityById('opportunity-1')?.lifecycle, 'ACTIVE')
  assert.equal(repository.findOpportunityById('opportunity-1')?.marketState, 'DELAYED')
  assert.equal(repository.findOpportunityById('opportunity-1')?.extensionState, 'UNKNOWN')
  assert.equal(repository.findOpportunityById('opportunity-1')?.referencePrice, null)
})

test('rejects a revised snapshot that reuses the same market sequence', async () => {
  const repository = createRepository()
  const bars: BarsBySymbol = {
    ABCD: [bar('2026-08-19T19:55:00.000Z', 100), bar('2026-08-20T14:30:00.000Z', 103)],
    SPY: [bar('2026-08-19T19:55:00.000Z', 500), bar('2026-08-20T14:30:00.000Z', 502)],
  }
  await runOpportunityMarketCycle({ repository, provider: providerFor(bars), now: () => now })
  const revised: BarsBySymbol = {
    ABCD: [bar('2026-08-19T19:55:00.000Z', 100), bar('2026-08-20T14:30:00.000Z', 110)],
    SPY: bars.SPY,
  }
  const result = await runOpportunityMarketCycle({ repository, provider: providerFor(revised), now: () => now })
  assert.equal(result.status, 'DEGRADED')
  assert.match(result.errors[0] ?? '', /market transition sequence was reused/)
})
