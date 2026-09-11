import assert from 'node:assert/strict'
import test from 'node:test'

import { requestSingleStockAnalysis, SingleStockAnalysisRequestError } from './singleStockAnalysis.ts'

const analysis = {
  symbol: 'AAPL',
  displayName: 'Apple Inc.',
  assetType: 'SINGLE_STOCK',
  capabilityCoverage: 'PARTIAL',
  ruleValidationStatus: 'UNVALIDATED',
  templateVersion: 'single-stock-partial-v1',
  marketDataAt: '2026-08-14T20:00:00.000Z',
  provider: { id: 'alpaca', label: 'Alpaca 完整 SIP', cadence: 'daily' },
  freshness: { status: 'FRESH', asOf: '2026-08-14T20:00:00.000Z' },
  profile: { primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers', source: 'massive', verifiedAt: '2026-08-15T12:00:00.000Z' },
  observation: {
    latestClose: 231.59,
    dailyChangePct: 0.42,
    return20dPct: 4.2,
    relativeVolume20d: 1.18,
    realizedVolatility20dPct: 24.8,
    spyReturn20dPct: 1.7,
    relativeStrength20dPct: 2.5,
    alignedSessions: 21,
  },
  missingCapabilities: ['SECTOR_BENCHMARK', 'FUNDAMENTALS_AND_VALUATION', 'EARNINGS_EXPECTATIONS', 'COMPANY_NEWS_AND_EVENTS'],
} as const

test('single-stock client normalizes the symbol and reads the success envelope', async () => {
  const calls: string[] = []
  const fetcher = (async (url: string | URL | Request) => {
    calls.push(String(url))
    return new Response(JSON.stringify({ success: true, data: analysis }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  const result = await requestSingleStockAnalysis(' aapl ', fetcher)
  assert.equal(result.symbol, 'AAPL')
  assert.deepEqual(calls, ['/api/single-stock-analyses/AAPL'])
})

test('single-stock client preserves safe API error metadata and rejects malformed envelopes', async () => {
  const failureFetcher = (async () => new Response(JSON.stringify({
    success: false, error: { code: 'NOT_IN_WATCHLIST', message: '请先加入自选' },
  }), { status: 404, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
  await assert.rejects(requestSingleStockAnalysis('AAPL', failureFetcher), (error: unknown) => {
    assert.ok(error instanceof SingleStockAnalysisRequestError)
    assert.equal(error.status, 404)
    assert.equal(error.code, 'NOT_IN_WATCHLIST')
    return true
  })

  const malformedFetcher = (async () => new Response(JSON.stringify({ data: analysis }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch
  await assert.rejects(requestSingleStockAnalysis('AAPL', malformedFetcher), /无效数据/)
  const unknownCapabilityFetcher = (async () => new Response(JSON.stringify({
    success: true, data: { ...analysis, missingCapabilities: ['UNKNOWN_CAPABILITY'] },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
  await assert.rejects(requestSingleStockAnalysis('AAPL', unknownCapabilityFetcher), /无效数据/)
  const omittedCapabilityFetcher = (async () => new Response(JSON.stringify({
    success: true, data: { ...analysis, missingCapabilities: ['SECTOR_BENCHMARK'] },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
  await assert.rejects(requestSingleStockAnalysis('AAPL', omittedCapabilityFetcher), /无效数据/)
  const invalidTimestampFetcher = (async () => new Response(JSON.stringify({
    success: true, data: { ...analysis, marketDataAt: 'not-a-date' },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
  await assert.rejects(requestSingleStockAnalysis('AAPL', invalidTimestampFetcher), /无效数据/)
  const unexpectedProviderLabelFetcher = (async () => new Response(JSON.stringify({
    success: true, data: { ...analysis, provider: { id: 'alpaca', label: 'Alpaca SIP', cadence: 'daily' } },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
  await assert.rejects(requestSingleStockAnalysis('AAPL', unexpectedProviderLabelFetcher), /无效数据/)
  await assert.rejects(requestSingleStockAnalysis('bad symbol', malformedFetcher), /格式无效/)
})
