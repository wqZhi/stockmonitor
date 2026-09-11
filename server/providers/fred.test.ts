import assert from 'node:assert/strict'
import test from 'node:test'

import { FredProvider } from './fred.ts'

test('selects the two newest valid DGS10 observations and exposes the previous close', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    observations: [
      { date: '2026-08-17', value: '.' },
      { date: '2026-08-14', value: '4.68' },
      { date: '2026-08-13', value: '' },
      { date: '2026-08-12', value: 'not-a-number' },
      { date: '2026-08-11', value: '4.61' },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } })

  try {
    const result = await new FredProvider('fred-secret').getTenYearYield()

    assert.deepEqual(result.data, {
      series: 'DGS10',
      value: 4.68,
      previous: 4.61,
      timestamp: '2026-08-14T21:00:00.000Z',
    })
    assert.equal(result.status.ok, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('fetches VIXCLS and VXNCLS and selects the newest non-empty observations', async () => {
  const originalFetch = globalThis.fetch
  const requestedUrls: URL[] = []
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    requestedUrls.push(url)
    const series = url.searchParams.get('series_id')
    const values = series === 'VIXCLS'
      ? [
          { date: '2026-08-17', value: '.' },
          { date: '2026-08-14', value: '15.24' },
          { date: '2026-08-13', value: '14.81' },
        ]
      : [
          { date: '2026-08-17', value: '' },
          { date: '2026-08-14', value: '18.73' },
          { date: '2026-08-13', value: '18.21' },
        ]
    return new Response(JSON.stringify({ observations: values }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  try {
    const result = await new FredProvider('fred-secret').getVolatilityIndices()

    assert.deepEqual(requestedUrls.map((url) => url.searchParams.get('series_id')).sort(), ['VIXCLS', 'VXNCLS'])
    assert.ok(requestedUrls.every((url) => url.searchParams.get('sort_order') === 'desc'))
    assert.ok(requestedUrls.every((url) => url.searchParams.get('file_type') === 'json'))
    assert.deepEqual(result.data, [
      {
        symbol: 'VIX',
        value: 15.24,
        previous: 14.81,
        timestamp: '2026-08-14T21:00:00.000Z',
      },
      {
        symbol: 'VXN',
        value: 18.73,
        previous: 18.21,
        timestamp: '2026-08-14T21:00:00.000Z',
      },
    ])
    assert.equal(result.status.ok, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('fails closed when FRED has no finite volatility observation', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    observations: [
      { date: '2026-08-17', value: '.' },
      { date: '2026-08-14', value: 'not-a-number' },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } })

  try {
    const result = await new FredProvider('fred-secret').getVolatilityIndices()
    assert.equal(result.data, undefined)
    assert.equal(result.status.ok, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})
