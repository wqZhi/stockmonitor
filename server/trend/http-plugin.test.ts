import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import type { TrendDetailDto, TrendListDto, TrendStatusDto } from '../../src/api/trend.ts'
import { trendHttpPlugin, type TrendHttpService } from './http-plugin.ts'

const status: TrendStatusDto = {
  mode: 'SHADOW', health: 'EMPTY', enabled: true, generatedAt: '2026-08-21T12:00:00.000Z',
  lastSuccessfulSession: '2026-08-20', activeCount: 0, closedCount: 0,
  universe: { symbols: 20, benchmarks: ['SPY', 'SMH'] }, researchBoundary: 'boundary',
}

function harness(options: { enabled?: boolean; service?: TrendHttpService } = {}) {
  let handler: ((request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void | Promise<void>) | undefined
  const service: TrendHttpService = options.service ?? {
    getStatus: () => status,
    list: () => ({ items: [], nextCursor: null }),
    getDetail: () => undefined,
  }
  const configureServer = trendHttpPlugin({ enabled: options.enabled ?? true, service }).configureServer
  if (typeof configureServer !== 'function') throw new Error('configureServer hook is unavailable')
  configureServer.call({} as never, {
    middlewares: { use(path: string, value: typeof handler) { assert.equal(path, '/api/trends'); handler = value } },
  } as never)
  return async (url: string, method = 'GET', headers: Record<string, string> = {}) => {
    assert.ok(handler)
    const request = new EventEmitter() as import('node:http').IncomingMessage
    request.url = url
    request.method = method
    request.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
    request.socket = {} as never
    const responseHeaders: Record<string, string> = {}
    let resolve!: (value: { status: number; body: Record<string, unknown>; headers: Record<string, string> }) => void
    const result = new Promise<{ status: number; body: Record<string, unknown>; headers: Record<string, string> }>((done) => { resolve = done })
    const rawResponse = {
      statusCode: 200,
      setHeader(name: string, value: string) { responseHeaders[name.toLowerCase()] = String(value) },
      end(payload = '{}') { resolve({ status: rawResponse.statusCode, body: JSON.parse(payload), headers: responseHeaders }) },
    }
    const response = rawResponse as unknown as import('node:http').ServerResponse
    await handler(request, response)
    return result
  }
}

test('serves status/list/detail with success envelopes and forwards strict list values', async () => {
  let listInput: unknown
  const detail = { id: 'trend-1' } as unknown as TrendDetailDto
  const invoke = harness({ service: {
    getStatus: () => status,
    list: (input) => { listInput = input; return { items: [], nextCursor: null } as TrendListDto },
    getDetail: (id) => id === 'trend-1' ? detail : undefined,
  } })
  assert.deepEqual((await invoke('/status')).body, { success: true, data: status })
  assert.deepEqual((await invoke('/?lifecycle=CLOSED&limit=3&cursor=abcd')).body, { success: true, data: { items: [], nextCursor: null } })
  assert.deepEqual(listInput, { lifecycle: 'CLOSED', limit: 3, cursor: 'abcd' })
  assert.deepEqual((await invoke('/trend-1')).body, { success: true, data: detail })
})

test('feature off is 404 and every route is GET-only', async () => {
  assert.equal((await harness({ enabled: false })('/status')).status, 404)
  for (const route of ['/status', '/', '/trend-1']) {
    const response = await harness()(route, 'POST')
    assert.equal(response.status, 405)
    assert.equal((response.body.error as { code: string }).code, 'METHOD_NOT_ALLOWED')
  }
})

test('rejects unknown/duplicate parameters, queries on status/detail, illegal ids, and missing detail', async () => {
  const invoke = harness()
  for (const route of [
    '/?wat=1', '/?limit=1&limit=2', '/?lifecycle=OPEN', '/?limit=0', '/?limit=1.5',
    '/?cursor=x', '/status?limit=1', '/trend-1?x=1', '/bad%2Fid', '/%2e%2e', '/a//b', '/a/b',
  ]) {
    assert.equal((await invoke(route)).status, 400, route)
  }
  assert.equal((await invoke('/trend-missing')).status, 404)
})

test('same-origin guard applies to read routes and internal errors are sanitized', async () => {
  const invoke = harness({ service: {
    getStatus: () => { throw new Error('/secret/data.sqlite provider payload=TOKEN') },
    list: () => { throw new Error('unused') }, getDetail: () => undefined,
  } })
  const forbidden = await invoke('/status', 'GET', {
    Host: '127.0.0.1:5173', Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site',
  })
  assert.equal(forbidden.status, 403)
  const failed = await invoke('/status')
  assert.equal(failed.status, 500)
  assert.equal(JSON.stringify(failed.body).includes('sqlite'), false)
  assert.equal(JSON.stringify(failed.body).includes('TOKEN'), false)
  assert.equal(failed.headers['cache-control'], 'no-store')
})

test('same-origin guard accepts any exact local dev port and rejects lookalike hosts', async () => {
  const invoke = harness()
  const alternatePort = await invoke('/status', 'GET', {
    Host: '127.0.0.1:5174', Origin: 'http://127.0.0.1:5174', 'Sec-Fetch-Site': 'same-origin',
  })
  assert.equal(alternatePort.status, 200)

  const localhostPort = await invoke('/status', 'GET', {
    Host: 'localhost:5174', Origin: 'http://localhost:5174',
  })
  assert.equal(localhostPort.status, 200)

  const lookalike = await invoke('/status', 'GET', {
    Host: '127.0.0.1.evil.example:5174', Origin: 'http://127.0.0.1.evil.example:5174',
  })
  assert.equal(lookalike.status, 403)

  const mismatchedPort = await invoke('/status', 'GET', {
    Host: '127.0.0.1:5174', Origin: 'http://127.0.0.1:5173',
  })
  assert.equal(mismatchedPort.status, 403)
})
