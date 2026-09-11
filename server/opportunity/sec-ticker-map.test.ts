import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SEC_TICKER_MAP_URL,
  SecTickerMapError,
  createSecTickerMapLoader,
  createSecTickerResolver,
  loadSecTickerResolver,
  parseSecTickerMap,
  parseTickerOverrides,
} from './sec-ticker-map.ts'

const USER_AGENT = 'Market Signal Radar test test@example.com'

function response(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

test('parses official SEC ticker data and normalizes unique CIKs', () => {
  const resolver = createSecTickerResolver(parseSecTickerMap({
    '0': { cik_str: 320193, ticker: 'aapl', title: 'Apple Inc.' },
    '1': { cik_str: '789019', ticker: 'MSFT', title: 'Microsoft Corporation' },
  }))

  assert.equal(resolver.tickerForCik('0000320193'), 'AAPL')
  assert.equal(resolver.tickerForCik('789019'), 'MSFT')
  assert.equal(resolver.tickerForCik('0000000001'), null)
  assert.equal(resolver.size, 2)
})

test('fails closed for malformed official rows and marks duplicate CIKs ambiguous', () => {
  assert.throws(
    () => parseSecTickerMap({ '0': { cik_str: 320193, ticker: 'AAPL' } }),
    (error: unknown) => error instanceof SecTickerMapError && error.code === 'SEC_TICKER_MAP_INVALID_RESPONSE',
  )

  const resolver = createSecTickerResolver(parseSecTickerMap({
    '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' },
    '1': { cik_str: 320193, ticker: 'GOOG', title: 'Apple duplicate' },
  }))
  assert.equal(resolver.tickerForCik('0000320193'), null)
  assert.equal(resolver.ambiguousCount, 1)
})

test('manual ticker overrides are normalized and take precedence', () => {
  const overrides = parseTickerOverrides(JSON.stringify({ CIK320193: 'aapl', '789019': 'MSFT' }))
  const resolver = createSecTickerResolver(parseSecTickerMap({
    '0': { cik_str: 320193, ticker: 'GOOG', title: 'Other' },
  }), overrides)

  assert.equal(resolver.tickerForCik('0000320193'), 'AAPL')
  assert.equal(resolver.tickerForCik('0000789019'), 'MSFT')
  assert.equal(resolver.overrideCount, 2)
})

test('loader validates the fixed SEC endpoint, bounds the response, and coalesces concurrent loads', async () => {
  let calls = 0
  const loader = createSecTickerMapLoader({
    userAgent: USER_AGENT,
    fetch: async (input, init) => {
      calls += 1
      assert.equal(String(input), SEC_TICKER_MAP_URL)
      assert.equal(init?.redirect, 'error')
      assert.equal((init?.headers as Record<string, string>)['User-Agent'], USER_AGENT)
      return response(JSON.stringify({ '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } }))
    },
  })

  const [first, second] = await Promise.all([loader.load(), loader.load()])
  assert.equal(calls, 1)
  assert.equal(createSecTickerResolver(first).tickerForCik('0000320193'), 'AAPL')
  assert.equal(createSecTickerResolver(second).tickerForCik('0000320193'), 'AAPL')
})

test('loader rejects HTTP errors, redirects, timeouts, and oversized responses without leaking body text', async () => {
  const httpLoader = createSecTickerMapLoader({
    userAgent: USER_AGENT,
    fetch: async () => response('secret response body', { status: 503, statusText: 'Unavailable' }),
  })
  await assert.rejects(httpLoader.load(), (error: unknown) => {
    return error instanceof SecTickerMapError
      && error.code === 'SEC_TICKER_MAP_HTTP_ERROR'
      && !error.message.includes('secret response body')
  })

  const redirectLoader = createSecTickerMapLoader({
    userAgent: USER_AGENT,
    fetch: async () => new Response('', { status: 200, headers: { location: 'https://evil.example/' } }),
  })
  await assert.rejects(redirectLoader.load(), (error: unknown) => error instanceof SecTickerMapError && error.code === 'SEC_TICKER_MAP_INVALID_URL')

  const timeoutLoader = createSecTickerMapLoader({
    userAgent: USER_AGENT,
    timeoutMs: 10,
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    }),
  })
  await assert.rejects(timeoutLoader.load(), (error: unknown) => error instanceof SecTickerMapError && error.code === 'SEC_TICKER_MAP_TIMEOUT')

  const oversizedLoader = createSecTickerMapLoader({
    userAgent: USER_AGENT,
    maxResponseBytes: 10,
    fetch: async () => response('{"too":"large payload"}'),
  })
  await assert.rejects(oversizedLoader.load(), (error: unknown) => error instanceof SecTickerMapError && error.code === 'SEC_TICKER_MAP_TOO_LARGE')
})

test('resolver is immutable at the public boundary', () => {
  const resolver = createSecTickerResolver(parseSecTickerMap({
    '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' },
  }))
  assert.equal(Object.isFrozen(resolver), true)
  assert.equal(Object.prototype.hasOwnProperty.call(resolver, 'map'), false)
})

test('official mapping outage degrades to explicit overrides without stopping the worker', async () => {
  const result = await loadSecTickerResolver({
    load: async () => {
      throw new SecTickerMapError('SEC_TICKER_MAP_TIMEOUT', 'SEC ticker 映射请求超时')
    },
  }, parseTickerOverrides('{"320193":"AAPL"}'))

  assert.equal(result.degraded, true)
  assert.equal(result.errorCode, 'SEC_TICKER_MAP_TIMEOUT')
  assert.equal(result.resolver.tickerForCik('0000320193'), 'AAPL')
  assert.equal(result.resolver.tickerForCik('0000789019'), null)
})
