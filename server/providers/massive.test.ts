import assert from 'node:assert/strict'
import test from 'node:test'

import { MassiveProvider } from './massive.ts'

test('requests newest index aggregates and normalizes descending results chronologically', async () => {
  const originalFetch = globalThis.fetch
  const urls: URL[] = []
  globalThis.fetch = async (input) => {
    urls.push(new URL(String(input)))
    return new Response(JSON.stringify({
      results: [
        { c: 22, t: Date.parse('2026-08-03T20:00:00.000Z') },
        { c: 20, t: Date.parse('2026-07-31T20:00:00.000Z') },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    const result = await new MassiveProvider('secret').getVolatilityIndices(
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-08-03T21:00:00.000Z'),
    )
    assert.equal(urls.length, 2)
    assert.ok(urls.every((url) => url.searchParams.get('sort') === 'desc'))
    assert.ok(urls.every((url) => url.searchParams.get('limit') === '2'))
    assert.equal(result.data?.[0]?.value, 22)
    assert.equal(result.data?.[0]?.previous, 20)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('fetches and normalizes Massive ticker metadata including single-stock profile fields without exposing the API key', async () => {
  const originalFetch = globalThis.fetch
  let requestedUrl: URL | undefined
  globalThis.fetch = async (input) => {
    requestedUrl = new URL(String(input))
    return new Response(JSON.stringify({
      results: {
        ticker: 'AAPL', name: 'Apple Inc.', type: 'CS', market: 'stocks', locale: 'us',
        currency_name: 'usd', active: true, primary_exchange: 'XNAS', sic_code: '3571',
        sic_description: 'Electronic Computers',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const result = await new MassiveProvider('secret').getTickerMetadata('AAPL')
    assert.equal(requestedUrl?.pathname, '/v3/reference/tickers/AAPL')
    assert.equal(requestedUrl?.searchParams.get('apiKey'), 'secret')
    assert.deepEqual(result.data, {
      symbol: 'AAPL', displayName: 'Apple Inc.', type: 'CS', market: 'stocks', locale: 'us', currency: 'usd', active: true,
      primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers',
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('ticker metadata fails closed when credentials or required fields are unavailable', async () => {
  assert.equal((await new MassiveProvider().getTickerMetadata('IWM')).data, undefined)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ results: { ticker: 'IWM', type: 'ETF' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  try {
    assert.equal((await new MassiveProvider('secret').getTickerMetadata('IWM')).data, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})
