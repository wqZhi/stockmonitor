import assert from 'node:assert/strict'
import test from 'node:test'

import { AlpacaWheelReader, AlpacaWheelReaderError } from './alpaca-wheel.ts'

const contractSymbol = 'QQQ260918P00400000'

test('Wheel reader reports configuration without exposing credentials or making a request', () => {
  let calls = 0
  const reader = new AlpacaWheelReader({ keyId: 'paper-key', secretKey: 'paper-secret', fetch: async () => {
    calls += 1
    throw new Error('unexpected')
  } })

  assert.deepEqual(reader.getStatus(), {
    configured: true,
    mode: 'PAPER',
    provider: 'ALPACA',
    tradingEnabled: false,
    marketDataFeed: 'indicative',
  })
  assert.equal(JSON.stringify(reader.getStatus()).includes('paper-key'), false)
  assert.equal(calls, 0)
})

test('Wheel reader fails closed when Paper credentials are missing', async () => {
  const reader = new AlpacaWheelReader({})
  assert.equal(reader.getStatus().configured, false)
  await assert.rejects(() => reader.getAccount(), (error: unknown) => {
    assert.ok(error instanceof AlpacaWheelReaderError)
    assert.equal(error.code, 'PROVIDER_NOT_CONFIGURED')
    return true
  })
})

test('Wheel account uses only the fixed Paper host and returns normalized cash and equity positions', async () => {
  const urls: string[] = []
  const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input, init) => {
    const url = String(input)
    urls.push(url)
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('APCA-API-KEY-ID'), 'key')
    assert.equal(headers.get('APCA-API-SECRET-KEY'), 'secret')
    assert.equal(init?.redirect, 'error')
    if (url.endsWith('/v2/account')) return jsonResponse({ cash: '12500.50', buying_power: '25001.00', options_buying_power: '12000.25', status: 'ACTIVE' })
    if (url.endsWith('/v2/positions')) return jsonResponse([
      { symbol: 'QQQ', asset_class: 'us_equity', qty: '100', avg_entry_price: '430.25', market_value: '44100' },
      { symbol: contractSymbol, asset_class: 'us_option', qty: '-1', avg_entry_price: '2.50', market_value: '-190' },
    ])
    throw new Error(`unexpected ${url}`)
  } })

  const result = await reader.getAccount()

  assert.deepEqual(urls.sort(), [
    'https://paper-api.alpaca.markets/v2/account',
    'https://paper-api.alpaca.markets/v2/positions',
  ])
  assert.deepEqual(result, {
    status: 'ACTIVE',
    cashCents: 1_250_050,
    buyingPowerCents: 2_500_100,
    optionsBuyingPowerCents: 1_200_025,
    positions: [
      { symbol: 'QQQ', assetClass: 'us_equity', qty: 100, averageEntryPriceCents: 43_025, marketValueCents: 4_410_000 },
      { symbol: contractSymbol, assetClass: 'us_option', qty: -1, averageEntryPriceCents: 250, marketValueCents: -19_000 },
    ],
  })
})

test('Wheel options joins contracts and indicative snapshots and filters by strategy', async () => {
  const urls: string[] = []
  const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    const url = new URL(String(input))
    urls.push(url.toString())
    if (url.hostname === 'paper-api.alpaca.markets') {
      assert.equal(url.pathname, '/v2/options/contracts')
      assert.equal(url.searchParams.get('type'), 'put')
      return jsonResponse({ option_contracts: [
        { symbol: contractSymbol, underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' },
        { symbol: 'QQQ260918C00400000', underlying_symbol: 'QQQ', type: 'call', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' },
      ] })
    }
    if (url.pathname === '/v2/stocks/QQQ/snapshot') return jsonResponse({ latestTrade: { p: 440.12, t: '2026-08-18T13:30:00Z' } })
    if (url.pathname === '/v1beta1/options/snapshots') {
      assert.equal(url.searchParams.get('symbols'), contractSymbol)
      return jsonResponse({ snapshots: {
      [contractSymbol]: {
        latestQuote: { bp: 2.45, ap: 2.55, t: '2026-08-18T13:30:01Z' },
        greeks: { delta: -0.2 },
        impliedVolatility: 0.28,
      },
      } })
    }
    throw new Error(`unexpected ${url}`)
  } })

  const result = await reader.getOptions({ symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', dteMin: 30, dteMax: 45 }, new Date('2026-08-18T12:00:00Z'))

  assert.equal(urls.length, 3)
  assert.equal(Object.isFrozen(result), true)
  assert.equal(Object.isFrozen(result.contracts), true)
  assert.deepEqual(result, {
    symbol: 'QQQ',
    underlyingPriceCents: 44_012,
    marketDataAt: '2026-08-18T13:30:01Z',
    feed: 'indicative',
    contracts: [{
      optionSymbol: contractSymbol,
      type: 'put',
      size: 100,
      feed: 'indicative',
      strategy: 'CASH_SECURED_PUT',
      expirationDate: '2026-09-18',
      dte: 31,
      strikePriceCents: 40_000,
      bidCents: 245,
      askCents: 255,
      deltaBps: -2_000,
      ivBps: 2_800,
      quoteAt: '2026-08-18T13:30:01Z',
    }],
  })
})

test('Wheel options requests calls for Covered Call and returns only call contracts', async () => {
  const callSymbol = 'QQQ260918C00450000'
  const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'paper-api.alpaca.markets') {
      assert.equal(url.searchParams.get('type'), 'call')
      return jsonResponse({ option_contracts: [
        { symbol: callSymbol, underlying_symbol: 'QQQ', type: 'call', expiration_date: '2026-09-18', strike_price: '450', size: '100', status: 'active' },
      ] })
    }
    if (url.pathname === '/v2/stocks/QQQ/snapshot') return jsonResponse({ latestTrade: { p: 440, t: '2026-08-18T13:30:00Z' } })
    return jsonResponse({ snapshots: { [callSymbol]: {
      latestQuote: { bp: 1.2, ap: 1.3, t: '2026-08-18T13:30:01Z' },
      greeks: { delta: 0.2 }, impliedVolatility: 0.25,
    } } })
  } })

  const result = await reader.getOptions({ symbol: 'QQQ', strategy: 'COVERED_CALL', dteMin: 30, dteMax: 45 }, new Date('2026-08-18T12:00:00Z'))
  assert.equal(result.contracts.length, 1)
  assert.equal(result.contracts[0].type, 'call')
  assert.equal(result.contracts[0].optionSymbol, callSymbol)
})

test('Wheel options de-duplicates the OCC optionSymbol and discards contracts outside the requested DTE window', async () => {
  const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'paper-api.alpaca.markets') return jsonResponse({ option_contracts: [
      { symbol: contractSymbol, underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' },
      { symbol: contractSymbol, underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' },
      { symbol: 'QQQ261218P00400000', underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-12-18', strike_price: '400', size: '100', status: 'active' },
    ] })
    if (url.pathname.includes('/stocks/')) return jsonResponse({ latestTrade: { p: 440, t: '2026-08-18T13:30:00Z' } })
    return jsonResponse({ snapshots: {
      [contractSymbol]: { latestQuote: { bp: 2, ap: 2.1, t: '2026-08-18T13:30:01Z' }, greeks: { delta: -0.2 }, impliedVolatility: 0.2 },
      QQQ261218P00400000: { latestQuote: { bp: 4, ap: 4.1, t: '2026-08-18T13:30:01Z' }, greeks: { delta: -0.3 }, impliedVolatility: 0.3 },
    } })
  } })

  const result = await reader.getOptions({ symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', dteMin: 30, dteMax: 45 }, new Date('2026-08-18T12:00:00Z'))
  assert.deepEqual(result.contracts.map((contract) => contract.optionSymbol), [contractSymbol])
})

test('Wheel options batches exact OCC symbols, skips sparse contracts, and uses the New York market date for DTE', async () => {
  const sparseSymbol = 'QQQ260918P00390000'
  const requestedSymbols: string[] = []
  const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'paper-api.alpaca.markets') {
      assert.equal(url.searchParams.get('expiration_date_gte'), '2026-09-17')
      assert.equal(url.searchParams.get('expiration_date_lte'), '2026-10-02')
      return jsonResponse({ option_contracts: [
        { symbol: contractSymbol, underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' },
        { symbol: sparseSymbol, underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '390', size: '100', status: 'active' },
      ] })
    }
    if (url.pathname.includes('/stocks/')) return jsonResponse({ latestTrade: { p: 440, t: '2026-08-19T03:31:00Z' } })
    requestedSymbols.push(...(url.searchParams.get('symbols') ?? '').split(','))
    return jsonResponse({ snapshots: {
      [contractSymbol]: { latestQuote: { bp: 2, ap: 2.1, t: '2026-08-19T03:31:01Z' }, greeks: { delta: -0.2 }, impliedVolatility: 0.2 },
      [sparseSymbol]: { latestQuote: { bp: 1.5, ap: 1.6, t: '2026-08-19T03:31:01Z' } },
    } })
  } })

  const result = await reader.getOptions(
    { symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', dteMin: 30, dteMax: 45 },
    new Date('2026-08-18T23:30:00-04:00'),
  )
  assert.deepEqual(requestedSymbols, [contractSymbol, sparseSymbol])
  assert.equal(result.contracts.length, 1)
  assert.equal(result.contracts[0].dte, 31)
})

test('Wheel options follows contract pagination before requesting exact snapshots', async () => {
  const pageTokens: Array<string | null> = []
  const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'paper-api.alpaca.markets') {
      pageTokens.push(url.searchParams.get('page_token'))
      return url.searchParams.get('page_token') === 'page-2'
        ? jsonResponse({ option_contracts: [{ symbol: contractSymbol, underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' }] })
        : jsonResponse({ option_contracts: [], next_page_token: 'page-2' })
    }
    if (url.pathname.includes('/stocks/')) return jsonResponse({ latestTrade: { p: 440, t: '2026-08-18T13:30:00Z' } })
    assert.equal(url.searchParams.get('symbols'), contractSymbol)
    return jsonResponse({ snapshots: { [contractSymbol]: {
      latestQuote: { bp: 2, ap: 2.1, t: '2026-08-18T13:30:01Z' }, greeks: { delta: -0.2 }, impliedVolatility: 0.2,
    } } })
  } })

  const result = await reader.getOptions({ symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', dteMin: 30, dteMax: 45 }, new Date('2026-08-18T12:00:00Z'))
  assert.deepEqual(pageTokens, [null, 'page-2'])
  assert.equal(result.contracts[0].optionSymbol, contractSymbol)
})

test('Wheel reader rejects structurally invalid collections and generic network failures with stable errors', async () => {
  const invalidPositions = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => String(input).endsWith('/account')
    ? jsonResponse({ cash: '1', buying_power: '1', options_buying_power: '1', status: 'ACTIVE' })
    : jsonResponse({ positions: [] }) })
  await assert.rejects(() => invalidPositions.getAccount(), hasCode('PROVIDER_INVALID_RESPONSE'))

  for (const badAccount of [[], { cash: '1', buying_power: '1', options_buying_power: '1' }]) {
    const reader = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => String(input).endsWith('/account')
      ? jsonResponse(badAccount)
      : jsonResponse([]) })
    await assert.rejects(() => reader.getAccount(), hasCode('PROVIDER_INVALID_RESPONSE'))
  }

  const invalidPosition = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => String(input).endsWith('/account')
    ? jsonResponse({ cash: '1', buying_power: '1', options_buying_power: '1', status: 'ACTIVE' })
    : jsonResponse([{ symbol: 'QQQ', asset_class: 'crypto', qty: '1', avg_entry_price: '1', market_value: '1' }]) })
  await assert.rejects(() => invalidPosition.getAccount(), hasCode('PROVIDER_INVALID_RESPONSE'))

  const invalidOptions = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async () => jsonResponse([]) })
  await assert.rejects(
    () => invalidOptions.getOptions({ symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', dteMin: 30, dteMax: 45 }),
    hasCode('PROVIDER_INVALID_RESPONSE'),
  )

  const invalidContract = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'paper-api.alpaca.markets') return jsonResponse({ option_contracts: [
      { symbol: 'not-occ', underlying_symbol: 'QQQ', type: 'put', expiration_date: '2026-09-18', strike_price: '400', size: '100', status: 'active' },
    ] })
    if (url.pathname.includes('/stocks/')) return jsonResponse({ latestTrade: { p: 440, t: '2026-08-18T13:30:00Z' } })
    return jsonResponse({ snapshots: {} })
  } })
  await assert.rejects(
    () => invalidContract.getOptions({ symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', dteMin: 30, dteMax: 45 }),
    hasCode('PROVIDER_INVALID_RESPONSE'),
  )

  const networkFailure = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async () => { throw new Error('socket secret=abc') } })
  await assert.rejects(() => networkFailure.getAccount(), (error: unknown) => {
    assert.ok(error instanceof AlpacaWheelReaderError)
    assert.equal(error.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(error.message.includes('abc'), false)
    return true
  })
})

test('Wheel reader rejects malformed upstream values, oversized responses, timeouts, and sanitizes errors', async () => {
  const malformed = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', fetch: async (input) => {
    if (String(input).endsWith('/v2/account')) return jsonResponse({ cash: 'NaN', buying_power: '1', status: 'ACTIVE' })
    return jsonResponse([])
  } })
  await assert.rejects(() => malformed.getAccount(), hasCode('PROVIDER_INVALID_RESPONSE'))

  const oversized = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', maxResponseBytes: 16, fetch: async () => jsonResponse({ cash: '12345678901234567890' }) })
  await assert.rejects(() => oversized.getAccount(), hasCode('PROVIDER_RESPONSE_TOO_LARGE'))

  const timeout = new AlpacaWheelReader({ keyId: 'key', secretKey: 'secret', timeoutMs: 5, fetch: async (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted paper-secret', 'AbortError')), { once: true })
  }) })
  await assert.rejects(() => timeout.getAccount(), hasCode('PROVIDER_TIMEOUT'))

  const rejected = new AlpacaWheelReader({ keyId: 'key', secretKey: 'paper-secret', fetch: async () => new Response('paper-secret', { status: 403 }) })
  await assert.rejects(() => rejected.getAccount(), (error: unknown) => {
    assert.ok(error instanceof AlpacaWheelReaderError)
    assert.equal(error.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(error.message.includes('paper-secret'), false)
    return true
  })
})

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function hasCode(code: string) {
  return (error: unknown) => error instanceof AlpacaWheelReaderError && error.code === code
}
