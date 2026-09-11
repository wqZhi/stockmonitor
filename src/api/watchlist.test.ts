import assert from 'node:assert/strict'
import test from 'node:test'

import {
  WatchlistRequestError,
  addWatchlistItem,
  deleteWatchlistItem,
  requestWatchlist,
  reorderWatchlist,
  validateWatchlistSymbol,
} from './watchlist.ts'

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const item = {
  symbol: 'IWM',
  displayName: 'iShares Russell 2000 ETF',
  assetType: 'BROAD_MARKET_ETF',
  isCoreAsset: false,
  isPinned: false,
  sortOrder: 3,
  quote: { price: 231.5, changePct: -0.25, marketDataAt: '2026-08-14T19:55:00Z', cadence: 'delayed-15m', stale: false },
  assessment: {
    capabilityCoverage: 'PARTIAL',
    ruleValidationStatus: 'UNVALIDATED',
    validatedSampleCount: 0,
    proxiedSectors: ['breadth'],
    reasons: ['部分指标使用代理数据'],
    assessedAt: '2026-08-14T20:00:00Z',
  },
} as const

test('watchlist client reads the success envelope and sends safe JSON writes', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    return jsonResponse({ success: true, data: { id: 'default', name: '我的 ETF', items: [item], capacity: { maxSymbols: 20, usedSymbols: 4, realtimeSlots: 10, realtimeUsed: 4, degradedSymbols: [] } } })
  }

  const watchlist = await requestWatchlist(fetcher)
  await addWatchlistItem(' iwm ', fetcher)
  await deleteWatchlistItem('IWM', fetcher)
  await reorderWatchlist(['SPY', 'QQQ', 'SMH', 'IWM'], fetcher)

  assert.equal(watchlist.items[0]?.symbol, 'IWM')
  assert.deepEqual(calls.map(({ url, init }) => [url, init?.method ?? 'GET']), [
    ['/api/watchlists/default', 'GET'],
    ['/api/watchlists/default/items', 'POST'],
    ['/api/watchlists/default/items/IWM', 'DELETE'],
    ['/api/watchlists/default/order', 'PUT'],
  ])
  assert.equal(calls[1]?.init?.body, JSON.stringify({ symbol: 'IWM' }))
  assert.equal(calls[3]?.init?.body, JSON.stringify({ symbols: ['SPY', 'QQQ', 'SMH', 'IWM'] }))
})

test('symbol validation normalizes the code and preserves structured API errors', async () => {
  let requestedUrl = ''
  const successFetcher: typeof fetch = async (input) => {
    requestedUrl = String(input)
    return jsonResponse({ success: true, data: { valid: true, profile: { symbol: 'IWM', displayName: 'IWM', assetType: 'BROAD_MARKET_ETF', exchange: 'ARCX', currency: 'USD' }, assessment: item.assessment, cacheExpiresAt: '2026-08-15T00:00:00Z' } })
  }
  const result = await validateWatchlistSymbol(' iwm ', successFetcher)
  assert.equal(result.profile.symbol, 'IWM')
  assert.equal(requestedUrl, '/api/symbols/validate?symbol=IWM')

  const failureFetcher: typeof fetch = async () => jsonResponse({ success: false, error: { code: 'NOT_ETF', message: '首批仅支持 ETF', field: 'symbol' } }, 422)
  await assert.rejects(validateWatchlistSymbol('AAPL', failureFetcher), (error: unknown) => {
    assert.ok(error instanceof WatchlistRequestError)
    assert.equal(error.code, 'NOT_ETF')
    assert.equal(error.status, 422)
    assert.equal(error.field, 'symbol')
    return true
  })
})

test('symbol validation accepts the compact server DTO and exposes one stable client shape', async () => {
  const fetcher: typeof fetch = async () => jsonResponse({
    success: true,
    data: {
      symbol: 'XLK', displayName: 'Technology Select Sector SPDR Fund', assetType: 'SECTOR_ETF',
      assessment: item.assessment,
    },
  })
  const result = await validateWatchlistSymbol('XLK', fetcher)
  assert.equal(result.valid, true)
  assert.equal(result.profile.symbol, 'XLK')
  assert.equal(result.profile.assetType, 'SECTOR_ETF')
})

test('symbol validation preserves single-stock partial analysis profiles', async () => {
  const fetcher: typeof fetch = async () => jsonResponse({
    success: true,
    data: {
      symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK',
      assessment: {
        ...item.assessment,
        capabilityCoverage: 'PARTIAL',
        reasons: ['单股第一阶段仅提供部分分析'],
      },
    },
  })
  const result = await validateWatchlistSymbol('aapl', fetcher)
  assert.equal(result.profile.symbol, 'AAPL')
  assert.equal(result.profile.assetType, 'SINGLE_STOCK')
  assert.equal(result.assessment.capabilityCoverage, 'PARTIAL')
})

test('watchlist client rejects invalid JSON and invalid local symbols', async () => {
  const invalidFetcher: typeof fetch = async () => new Response('<html>', { status: 502 })
  await assert.rejects(requestWatchlist(invalidFetcher), /无效数据/)
  assert.throws(() => addWatchlistItem('bad symbol', invalidFetcher), /格式无效/)
})

test('watchlist client rejects a valid-JSON payload without the API envelope', async () => {
  const malformedFetcher: typeof fetch = async () => jsonResponse(null)
  await assert.rejects(requestWatchlist(malformedFetcher), /无效数据/)
})
