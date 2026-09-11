import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar, ProviderResult } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import { SingleStockAnalysisService, SingleStockAnalysisError } from './service.ts'

const item = Object.freeze({
  symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK' as const, isCoreAsset: false, isPinned: false, sortOrder: 3,
  assessment: { capabilityCoverage: 'PARTIAL' as const, ruleValidationStatus: 'UNVALIDATED' as const, reasons: [], assessedAt: '2026-08-15T00:00:00Z' },
})
const profile = Object.freeze({
  symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers',
  source: 'massive' as const, verifiedAt: '2026-08-15T00:00:00Z', templateVersion: 'single-stock-partial-v1' as const,
})

function bars(base: number): readonly MarketBar[] {
  const dates: string[] = []
  const cursor = new Date('2026-06-22T12:00:00.000Z')
  while (dates.length < 22) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates.map((date, index) => ({
    timestamp: `${date}T12:00:00.000Z`, open: base + index,
    high: base + index + 1, low: base + index - 1, close: base + index, volume: 1_000 + index,
  }))
}

test('loads only a watchlisted SINGLE_STOCK and exposes observation-only DTO', async () => {
  let requestedSymbols: readonly string[] = []
  const service = new SingleStockAnalysisService(
    { findItem: () => item } as never,
    { find: () => profile } as never,
    async (symbols): Promise<ProviderResult<Record<string, readonly MarketBar[]>>> => {
      requestedSymbols = symbols
      return { data: { AAPL: bars(100), SPY: bars(200) }, status: { id: 'alpaca', label: 'internal provider label', ok: true, cadence: 'daily', message: 'ok' } }
    },
    () => new Date('2026-07-23T21:00:00Z'),
  )
  const result = await service.get('AAPL')
  assert.deepEqual(requestedSymbols, ['AAPL', 'SPY', 'XLK'], '个股需连同其行业 ETF 一起取，才能做回撤分解')
  assert.equal(result.capabilityCoverage, 'PARTIAL')
  assert.equal(result.ruleValidationStatus, 'UNVALIDATED')
  assert.equal(result.provider.label, 'Alpaca 完整 SIP')
  assert.equal(result.provider.cadence, 'daily')
  assert.deepEqual(result.missingCapabilities, ['SECTOR_BENCHMARK', 'FUNDAMENTALS_AND_VALUATION', 'EARNINGS_EXPECTATIONS', 'COMPANY_NEWS_AND_EVENTS'],
    '回撤分解只是行业基准的一个维度，不得据此宣称该能力已具备')
  assert.equal(result.drawdownDecomposition.sectorEtf, 'XLK')
  assert.ok(!/(direction|stage|votes|buy|sell|action|amount)/i.test(JSON.stringify(result)))
})

test('fails closed for missing/non-stock watchlist items before calling Alpaca', async () => {
  for (const found of [undefined, { ...item, assetType: 'INDEX_THEME_ETF' as const }]) {
    let calls = 0
    const service = new SingleStockAnalysisService(
      { findItem: () => found } as never, { find: () => profile } as never,
      async () => { calls += 1; throw new Error('should not run') },
    )
    await assert.rejects(() => service.get('AAPL'), (error) => error instanceof SingleStockAnalysisError && ['NOT_FOUND', 'UNSUPPORTED_ASSET'].includes(error.code))
    assert.equal(calls, 0)
  }
})

test('rejects invalid symbols and missing verified profiles before calling Alpaca', async () => {
  const invalidSymbolService = new SingleStockAnalysisService(
    { findItem: () => { throw new Error('should not run') } } as never,
    { find: () => profile } as never,
    async () => { throw new Error('should not run') },
  )
  await assert.rejects(() => invalidSymbolService.get('bad symbol'), (error) => error instanceof SingleStockAnalysisError && error.code === 'INVALID_SYMBOL')

  let calls = 0
  const missingProfileService = new SingleStockAnalysisService(
    { findItem: () => item } as never,
    { find: () => undefined } as never,
    async () => { calls += 1; throw new Error('should not run') },
  )
  await assert.rejects(() => missingProfileService.get('AAPL'), (error) => error instanceof SingleStockAnalysisError && error.code === 'NOT_FOUND')
  assert.equal(calls, 0)
})

test('provider failure is explicit and sanitized', async () => {
  const service = new SingleStockAnalysisService(
    { findItem: () => item } as never, { find: () => profile } as never,
    async () => ({ status: { id: 'alpaca', label: 'Alpaca SIP', ok: false, cadence: 'daily', message: '/private/api-key failed' } }),
  )
  await assert.rejects(() => service.get('AAPL'), (error) => error instanceof SingleStockAnalysisError
    && error.code === 'PROVIDER_UNAVAILABLE' && !error.message.includes('/private'))
})

test('provider exceptions and unusable bar payloads are sanitized as unavailable', async () => {
  const throwingProvider = new SingleStockAnalysisService(
    { findItem: () => item } as never, { find: () => profile } as never,
    async () => { throw new Error('/private/api-key failed') },
  )
  await assert.rejects(() => throwingProvider.get('AAPL'), (error) => error instanceof SingleStockAnalysisError
    && error.code === 'PROVIDER_UNAVAILABLE' && !error.message.includes('/private'))

  const badPayloadProvider = new SingleStockAnalysisService(
    { findItem: () => item } as never, { find: () => profile } as never,
    async () => ({ data: { AAPL: [], SPY: [] }, status: { id: 'alpaca', label: 'Alpaca SIP', ok: true, cadence: 'daily', message: 'ok' } }),
  )
  await assert.rejects(() => badPayloadProvider.get('AAPL'), (error) => error instanceof SingleStockAnalysisError
    && error.code === 'PROVIDER_UNAVAILABLE' && !error.message.includes('/private'))
})

const barsOk = async (): Promise<ProviderResult<Record<string, readonly MarketBar[]>>> => ({
  data: { AAPL: bars(100), SPY: bars(200), XLK: bars(150) },
  status: { id: 'alpaca', label: 'internal provider label', ok: true, cadence: 'daily', message: 'ok' },
})

const serviceWithSafety = (safety: ConstructorParameters<typeof SingleStockAnalysisService>[4]) =>
  new SingleStockAnalysisService(
    { findItem: () => item } as never,
    { find: () => profile } as never,
    barsOk,
    () => new Date('2026-07-23T21:00:00Z'),
    safety,
  )

const FACTS = { facts: { 'us-gaap': {
  NetCashProvidedByUsedInOperatingActivities: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 100_000_000_000 }] } },
  OperatingIncomeLoss: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 90_000_000_000 }] } },
  CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: '2025-12-31', val: 50_000_000_000 }] } },
} } }

test('financial safety is attached when SEC data resolves', async () => {
  const service = serviceWithSafety({
    lookup: { cikFor: async () => '0000320193' },
    provider: { getCompanyFacts: async () => FACTS },
  })
  const result = await service.get('AAPL')
  assert.equal(result.financialSafety?.rating, 'RESILIENT')
  assert.equal(result.financialSafety?.operatingCashFlow, 100_000_000_000)
})

test('a SEC failure degrades only the safety panel, never the price analysis', async () => {
  const failures: Array<ConstructorParameters<typeof SingleStockAnalysisService>[4]> = [
    { lookup: { cikFor: async () => { throw new Error('map unavailable') } }, provider: { getCompanyFacts: async () => FACTS } },
    { lookup: { cikFor: async () => '1' }, provider: { getCompanyFacts: async () => { throw new Error('SEC 429') } } },
    { lookup: { cikFor: async () => undefined }, provider: { getCompanyFacts: async () => FACTS } },
  ]
  for (const safety of failures) {
    const result = await serviceWithSafety(safety).get('AAPL')
    assert.equal(result.financialSafety, undefined, '取不到就是未检查')
    assert.equal(result.capabilityCoverage, 'PARTIAL', '价格分析必须照常返回')
    assert.equal(result.drawdownDecomposition.sectorEtf, 'XLK')
  }
})

test('without the safety dependency the analysis still works', async () => {
  const result = await serviceWithSafety(undefined).get('AAPL')
  assert.equal(result.financialSafety, undefined)
  assert.equal(result.capabilityCoverage, 'PARTIAL')
})
