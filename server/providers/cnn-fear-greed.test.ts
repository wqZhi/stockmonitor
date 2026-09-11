import assert from 'node:assert/strict'
import test from 'node:test'

import { CnnFearGreedProvider } from './cnn-fear-greed.ts'

test('uses the short-lived cookie issued by the CNN page for its internal data request', async () => {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; headers: Headers }> = []
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), headers: new Headers(init?.headers) })
    if (requests.length === 1) {
      return new Response('<html></html>', {
        status: 200,
        headers: {
          'content-type': 'text/html',
          'set-cookie': 'FastAB=do-not-forward; Path=/, wbdFch=short-lived; Max-Age=30; Path=/',
        },
      })
    }
    return new Response(JSON.stringify({
      fear_and_greed: { score: 62.4, rating: 'greed', timestamp: '2026-08-17T15:58:19+00:00' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    const result = await new CnnFearGreedProvider().getFearGreedIndex()
    assert.equal(requests.length, 2)
    assert.match(requests[0].url, /cnn\.com\/markets\/fear-and-greed/)
    assert.match(requests[1].url, /production\.dataviz\.cnn\.io/)
    assert.equal(requests[1].headers.get('cookie'), 'wbdFch=short-lived')
    assert.equal(result.data?.value, 62.4)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('strictly parses CNN internal Fear & Greed JSON', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    fear_and_greed: {
      score: 46.5,
      rating: 'neutral',
      timestamp: '2026-08-16T20:00:00.000Z',
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })

  try {
    const result = await new CnnFearGreedProvider().getFearGreedIndex()
    assert.deepEqual(result.data, {
      value: 46.5,
      rating: 'neutral',
      timestamp: '2026-08-16T20:00:00.000Z',
    })
    assert.equal(result.status.id, 'cnn')
    assert.equal(result.status.ok, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('rejects HTTP 418 and HTML responses instead of manufacturing a reading', async () => {
  const originalFetch = globalThis.fetch
  const responses = [
    new Response('teapot', { status: 418, headers: { 'content-type': 'text/plain' } }),
    new Response('<html><body>challenge</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  ]

  try {
    for (const response of responses) {
      globalThis.fetch = async () => response.clone()
      const result = await new CnnFearGreedProvider().getFearGreedIndex()
      assert.equal(result.data, undefined)
      assert.equal(result.status.ok, false)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('rejects out-of-range scores and incomplete internal JSON', async () => {
  const originalFetch = globalThis.fetch
  const payloads = [
    { fear_and_greed: { score: -0.1, rating: 'extreme fear', timestamp: '2026-08-16T20:00:00.000Z' } },
    { fear_and_greed: { score: 100.1, rating: 'extreme greed', timestamp: '2026-08-16T20:00:00.000Z' } },
    { fear_and_greed: { score: 50, timestamp: '2026-08-16T20:00:00.000Z' } },
    { fear_and_greed: { score: 50, rating: 'neutral' } },
    { fear_and_greed: { score: '50', rating: 'neutral', timestamp: '2026-08-16T20:00:00.000Z' } },
  ]

  try {
    for (const payload of payloads) {
      globalThis.fetch = async () => new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
      const result = await new CnnFearGreedProvider().getFearGreedIndex()
      assert.equal(result.data, undefined, `expected invalid payload to fail closed: ${JSON.stringify(payload)}`)
      assert.equal(result.status.ok, false)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})
