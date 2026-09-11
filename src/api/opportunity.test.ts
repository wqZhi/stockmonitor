import assert from 'node:assert/strict'
import test from 'node:test'

import {
  OpportunityRequestError,
  requestOpportunityDetail,
  requestOpportunityList,
  requestOpportunityStatus,
  submitOpportunityFeedback,
} from './opportunity.ts'

function response(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('opportunity client uses stable read and feedback endpoints', async () => {
  const calls: Array<[string, string, string | null]> = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push([String(input), init?.method ?? 'GET', typeof init?.body === 'string' ? init.body : null])
    return response({ success: true, data: { ok: true } })
  }
  await requestOpportunityStatus(fetcher)
  await requestOpportunityList({ lifecycle: 'ACTIVE', marketState: 'DELAYED', limit: 20, cursor: 'abc' }, fetcher)
  await requestOpportunityList({ lifecycle: 'CLOSED', limit: 10 }, fetcher)
  await requestOpportunityDetail('opportunity-1', fetcher)
  await submitOpportunityFeedback({ requestId: '550e8400-e29b-41d4-a716-446655440000', opportunityId: 'opportunity-1', rating: 'USEFUL' }, fetcher)

  assert.deepEqual(calls.map(([url, method]) => [url, method]), [
    ['/api/opportunities/status', 'GET'],
    ['/api/opportunities?lifecycle=ACTIVE&marketState=DELAYED&limit=20&cursor=abc', 'GET'],
    ['/api/opportunities?lifecycle=CLOSED&limit=10', 'GET'],
    ['/api/opportunities/opportunity-1', 'GET'],
    ['/api/opportunities/opportunity-1/feedback', 'POST'],
  ])
  assert.equal(JSON.parse(calls[4]?.[2] ?? '{}').rating, 'USEFUL')
})

test('opportunity client rejects malformed envelopes and preserves safe API errors', async () => {
  await assert.rejects(requestOpportunityStatus(async () => response(null)), /无效数据/)
  await assert.rejects(requestOpportunityStatus(async () => response({
    success: false, error: { code: 'RADAR_DISABLED', message: '机会雷达未启用' },
  }, 404)), (error: unknown) => {
    assert.ok(error instanceof OpportunityRequestError)
    assert.equal(error.status, 404)
    assert.equal(error.code, 'RADAR_DISABLED')
    return true
  })
  assert.throws(() => requestOpportunityDetail('../secret'), /opportunityId/)
})
