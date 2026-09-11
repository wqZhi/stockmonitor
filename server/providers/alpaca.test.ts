import assert from 'node:assert/strict'
import test from 'node:test'

import { AlpacaProvider, parseAlpacaBars } from './alpaca'

test('normalizes Alpaca bars and ignores malformed records', () => {
  const result = parseAlpacaBars({
    bars: {
      QQQ: [
        { t: '2026-07-30T17:40:00Z', o: 680, h: 682, l: 679, c: 681, v: 1000, vw: 680.5 },
        { t: 'bad', c: 'not-a-number' },
      ],
    },
  })

  assert.deepEqual(result.QQQ, [{
    timestamp: '2026-07-30T17:40:00Z',
    open: 680,
    high: 682,
    low: 679,
    close: 681,
    volume: 1000,
    vwap: 680.5,
  }])
})

test('reports missing credentials without making a request', async () => {
  const result = await new AlpacaProvider({}).getBars(
    ['QQQ'],
    '5Min',
    new Date('2026-07-30T12:00:00Z'),
    new Date('2026-07-30T13:00:00Z'),
  )

  assert.equal(result.status.ok, false)
  assert.match(result.status.message, /缺少/)
})

test('fetches and normalizes authenticated Alpaca bars', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    assert.equal(new Headers(init?.headers).get('APCA-API-KEY-ID'), 'key')
    return new Response(JSON.stringify({
      bars: {
        QQQ: [{ t: '2026-07-30T17:40:00Z', o: 680, h: 682, l: 679, c: 681, v: 1000, vw: 680.5 }],
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const result = await new AlpacaProvider({ keyId: 'key', secretKey: 'secret' }).getBars(
      ['QQQ'],
      '5Min',
      new Date('2026-07-30T12:00:00Z'),
      new Date('2026-07-30T18:00:00Z'),
    )

    assert.equal(result.status.ok, true)
    assert.equal(result.data?.QQQ[0].close, 681)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('follows Alpaca page tokens and merges bars without dropping later symbols', async () => {
  const originalFetch = globalThis.fetch
  const requestedTokens: Array<string | null> = []
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    requestedTokens.push(url.searchParams.get('page_token'))
    const payload = url.searchParams.get('page_token') === 'page-2'
      ? { bars: { SPY: [{ t: '2026-07-30T17:40:00Z', o: 600, h: 602, l: 599, c: 601, v: 1000 }] } }
      : {
        bars: { QQQ: [{ t: '2026-07-30T17:40:00Z', o: 680, h: 682, l: 679, c: 681, v: 1000 }] },
        next_page_token: 'page-2',
      }
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const result = await new AlpacaProvider({ keyId: 'key', secretKey: 'secret' }).getBars(
      ['SPY', 'QQQ'],
      '5Min',
      new Date('2026-07-30T12:00:00Z'),
      new Date('2026-07-30T18:00:00Z'),
    )

    assert.deepEqual(requestedTokens, [null, 'page-2'])
    assert.equal(result.data?.SPY[0].close, 601)
    assert.equal(result.data?.QQQ[0].close, 681)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('returns a sanitized provider error for rejected requests', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('forbidden', { status: 403 })

  try {
    const result = await new AlpacaProvider({ keyId: 'key', secretKey: 'secret' }).getBars(
      ['QQQ'],
      '1Day',
      new Date('2026-07-01T12:00:00Z'),
      new Date('2026-07-30T18:00:00Z'),
    )

    assert.equal(result.status.ok, false)
    assert.equal(result.status.message, 'HTTP 403')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('bounds the entire paginated collection with one deadline', async () => {
  const originalFetch = globalThis.fetch
  let requestCount = 0
  globalThis.fetch = async (_input, init) => {
    requestCount += 1
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 25)
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    })
    return new Response(JSON.stringify({
      bars: {
        QQQ: [{ t: `2026-07-30T17:${39 + requestCount}:00Z`, o: 680, h: 682, l: 679, c: 681, v: 1000 }],
      },
      ...(requestCount === 1 ? { next_page_token: 'page-2' } : {}),
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const result = await new AlpacaProvider({
      keyId: 'key',
      secretKey: 'secret',
      requestDeadlineMs: 35,
    } as ConstructorParameters<typeof AlpacaProvider>[0]).getBars(
      ['QQQ'],
      '5Min',
      new Date('2026-07-30T12:00:00Z'),
      new Date('2026-07-30T18:00:00Z'),
    )

    assert.equal(requestCount, 2)
    assert.equal(result.status.ok, false)
    assert.match(result.status.message, /超时/)
  } finally {
    globalThis.fetch = originalFetch
  }
})
