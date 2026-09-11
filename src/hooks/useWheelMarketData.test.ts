import assert from 'node:assert/strict'
import test from 'node:test'

import { loadWheelMarketSnapshot } from './useWheelMarketData.ts'

const response = (data: unknown) => Promise.resolve(new Response(JSON.stringify({ success: true, data }), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
}))

test('loads options and account only when the read-only provider is configured', async () => {
  const calls: string[] = []
  const fetcher = (input: string | URL | Request) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/status')) return response({ configured: true, mode: 'PAPER', provider: 'ALPACA', tradingEnabled: false, marketDataFeed: 'indicative' })
    if (url.endsWith('/account')) return response({ status: 'ACTIVE', cashCents: 1, buyingPowerCents: 1, optionsBuyingPowerCents: 1, positions: [] })
    return response({ symbol: 'QQQ', underlyingPriceCents: 44_000, marketDataAt: '2026-08-18T14:00:00Z', feed: 'indicative', contracts: [] })
  }
  const result = await loadWheelMarketSnapshot('QQQ', 'CASH_SECURED_PUT', fetcher as typeof fetch)
  assert.equal(result.status.configured, true)
  assert.equal(result.account?.status, 'ACTIVE')
  assert.equal(result.options?.symbol, 'QQQ')
  assert.equal(calls.length, 3)
})

test('keeps manual simulation available when Alpaca is not configured', async () => {
  const fetcher = () => response({ configured: false, mode: 'PAPER', provider: 'ALPACA', tradingEnabled: false, marketDataFeed: 'indicative' })
  const result = await loadWheelMarketSnapshot('QQQ', 'CASH_SECURED_PUT', fetcher as typeof fetch)
  assert.equal(result.status.configured, false)
  assert.equal(result.account, undefined)
  assert.equal(result.options, undefined)
})
