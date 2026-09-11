import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TrendRequestError,
  requestTrendDetail,
  requestTrendList,
  requestTrendStatus,
} from './trend.ts'

function response(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('trend client uses the independent status, list and detail endpoints', async () => {
  const calls: string[] = []
  const fetcher: typeof fetch = async (input) => {
    calls.push(String(input))
    return response({ success: true, data: { ok: true } })
  }

  await requestTrendStatus(fetcher)
  await requestTrendList({ lifecycle: 'ACTIVE', limit: 20, cursor: 'next' }, fetcher)
  await requestTrendList({ lifecycle: 'CLOSED', limit: 10 }, fetcher)
  await requestTrendDetail('trend-1', fetcher)

  assert.deepEqual(calls, [
    '/api/trends/status',
    '/api/trends?lifecycle=ACTIVE&limit=20&cursor=next',
    '/api/trends?lifecycle=CLOSED&limit=10',
    '/api/trends/trend-1',
  ])
})

test('trend client rejects unsafe IDs and preserves safe API errors', async () => {
  assert.throws(() => requestTrendDetail('../secret'), /trendId/)
  await assert.rejects(requestTrendStatus(async () => response({
    success: false,
    error: { code: 'TREND_DISABLED', message: '趋势引擎未启用' },
  }, 404)), (error: unknown) => {
    assert.ok(error instanceof TrendRequestError)
    assert.equal(error.status, 404)
    assert.equal(error.code, 'TREND_DISABLED')
    return true
  })
  await assert.rejects(requestTrendStatus(async () => response(null)), /无效数据/)
})
