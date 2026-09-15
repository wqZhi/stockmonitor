import assert from 'node:assert/strict'
import test from 'node:test'

import {
  appendRadarCommitmentEvent,
  createRadarCommitment,
  RadarRequestError,
  requestRadarCommitments,
  type CreateRadarCommitmentRequest,
} from './radar.ts'

interface Captured {
  readonly url: string
  readonly method: string | undefined
  readonly headers: Record<string, string>
  readonly body: unknown
}

function stubFetch(status: number, payload: unknown, captured: Captured[] = []): typeof fetch {
  return (async (url: string, init: RequestInit = {}) => {
    captured.push({
      url,
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    })
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    } as Response
  }) as unknown as typeof fetch
}

const CREATE: CreateRadarCommitmentRequest = {
  requestId: 'req-01HQZX9K2M4P',
  ticker: 'MU',
  protocol: 'LONG',
  entrySessionDate: '2026-09-11',
  entryPrice: 977.41,
  thesis: '内存周期仍在加速',
  invalidation: '合约价格连续两季下行',
  exitRule: { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 },
  reviewIntervalDays: 90,
}

test('列表请求不带参数时不发送空查询串', async () => {
  const captured: Captured[] = []
  await requestRadarCommitments({}, stubFetch(200, { success: true, data: { commitments: [], researchBoundary: 'x' } }, captured))
  assert.equal(captured[0].url, '/api/radar/commitments')

  const withStatus: Captured[] = []
  await requestRadarCommitments({ status: 'OPEN' }, stubFetch(200, { success: true, data: { commitments: [], researchBoundary: 'x' } }, withStatus))
  assert.equal(withStatus[0].url, '/api/radar/commitments?status=OPEN')
})

test('建承诺是 POST + JSON，请求体原样带上 requestId 以保证重试幂等', async () => {
  const captured: Captured[] = []
  await createRadarCommitment(CREATE, stubFetch(201, { success: true, data: { id: 'commit-1' } }, captured))
  assert.equal(captured[0].method, 'POST')
  assert.equal(captured[0].headers['Content-Type'], 'application/json')
  assert.deepEqual(captured[0].body, CREATE)
})

test('服务端返回的 field 被带到异常上，表单才能指出是哪一项', async () => {
  const fetcher = stubFetch(400, {
    success: false,
    error: { code: 'INVALID_REQUEST', message: 'invalidation 不能为空', field: 'invalidation' },
  })
  await assert.rejects(
    () => createRadarCommitment(CREATE, fetcher),
    (error: unknown) => {
      assert.ok(error instanceof RadarRequestError)
      assert.equal(error.field, 'invalidation')
      assert.equal(error.code, 'INVALID_REQUEST')
      assert.equal(error.status, 400)
      return true
    },
  )
})

test('重复提交的 409 原样透出，不被当成成功', async () => {
  const fetcher = stubFetch(409, {
    success: false,
    error: { code: 'ALREADY_RECORDED', message: '这条承诺已经记录过了' },
  })
  await assert.rejects(() => createRadarCommitment(CREATE, fetcher), /已经记录过了/)
})

test('HTTP 200 但 success:false 仍然算失败——不能把错误当数据渲染', async () => {
  const fetcher = stubFetch(200, { success: false, error: { message: '内部错误' } })
  await assert.rejects(() => requestRadarCommitments({}, fetcher), /内部错误/)
})

test('响应不是 JSON 或形状不对时报明确错误，不返回 undefined', async () => {
  const broken = (async () => ({
    ok: true, status: 200, json: async () => { throw new Error('not json') },
  } as unknown as Response)) as unknown as typeof fetch
  await assert.rejects(() => requestRadarCommitments({}, broken), /返回无效数据/)

  await assert.rejects(() => requestRadarCommitments({}, stubFetch(200, { data: {} })), /返回无效数据/)
})

test('网络异常被包成 RadarRequestError，不向上抛原始 TypeError', async () => {
  const offline = (async () => { throw new Error('Failed to fetch') }) as unknown as typeof fetch
  await assert.rejects(
    () => requestRadarCommitments({}, offline),
    (error: unknown) => error instanceof RadarRequestError && /Failed to fetch/.test((error as Error).message),
  )
})

test('事件追加的 URL 用承诺 ID，非法 ID 在发请求前就被拒', async () => {
  const captured: Captured[] = []
  await appendRadarCommitmentEvent('commit-MU-2026-09-11-abc', { kind: 'REVIEW', thesisDirection: 'UNCHANGED' },
    stubFetch(201, { success: true, data: { id: 'commit-MU-2026-09-11-abc' } }, captured))
  assert.equal(captured[0].url, '/api/radar/commitments/commit-MU-2026-09-11-abc/events')
  assert.deepEqual(captured[0].body, { kind: 'REVIEW', thesisDirection: 'UNCHANGED' })

  // 与 requestOpportunityDetail 一致：ID 校验同步抛出，不构造 Promise 就先挡住
  assert.throws(
    () => appendRadarCommitmentEvent('../../etc/passwd', { kind: 'CLOSED' }, stubFetch(201, { success: true, data: {} })),
    /commitmentId 格式无效/,
  )
})
