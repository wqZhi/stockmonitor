import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createWheelLeg,
  createWheelPosition,
  createWheelCycle,
  requestWheelWorkspace,
  requestWheelLegObservations,
  appendWheelLegObservation,
  recordWheelLegEvent,
  saveWheelSettings,
  WheelRequestError,
  type WheelLegInput,
  type WheelLegObservation,
} from './wheel.ts'

type ObservationProvenance = Pick<WheelLegObservation, 'ruleVersion' | 'snapshotSha256'>

const observationProvenance: ObservationProvenance = {
  ruleVersion: 'wheel-paper-v1',
  snapshotSha256: 'a'.repeat(64),
}

const legInput: WheelLegInput = {
  strategy: 'CASH_SECURED_PUT',
  symbol: 'QQQ',
  contracts: 1,
  underlyingPriceCents: 45000,
  strikePriceCents: 44000,
  optionPriceCents: 250,
  bidCents: 240,
  askCents: 260,
  limitPriceCents: 250,
  feesCents: 0,
  dte: 35,
  deltaBps: -2000,
  ivBps: 2800,
  ivPercentileBps: 6500,
  marketDataAt: '2026-08-17T16:00:00.000Z',
  eventCheck: 'CLEAR',
  coverageConfirmed: true,
  assignmentPlanConfirmed: true,
  standardContractConfirmed: true,
}

function response(data: unknown, ok = true, status = 200): Response {
  return new Response(JSON.stringify({ success: ok, ...(ok ? { data } : { error: { code: 'BAD_REQUEST', message: '请求无效' } }) }), { status, headers: { 'Content-Type': 'application/json' } })
}

test('requests Wheel workspace with an encoded symbol and limit', async () => {
  const calls: Request[] = []
  const data = { cycles: [], legs: [], settings: null }
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init))
    return response(data)
  }

  assert.deepEqual(await requestWheelWorkspace('QQQ', 10, fetcher), data)
  assert.equal(calls[0]?.url, 'http://localhost/api/wheel/workspace?symbol=QQQ&limit=10')
  assert.equal(calls[0]?.headers.get('accept'), 'application/json')
})

test('posts original Wheel input to create a cycle and leg', async () => {
  const calls: Request[] = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init))
    return response({ id: 'cycle-1', status: 'OPEN' })
  }

  await createWheelCycle({ requestId: 'req-1', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', notes: '' }, fetcher)
  await createWheelLeg('cycle-1', { requestId: 'req-2', input: legInput }, fetcher)

  assert.equal(calls[0]?.method, 'POST')
  assert.equal(calls[0]?.url, 'http://localhost/api/wheel/cycles')
  assert.deepEqual(await calls[0]?.json(), { requestId: 'req-1', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', notes: '' })
  assert.equal(calls[1]?.url, 'http://localhost/api/wheel/cycles/cycle-1/legs')
  assert.deepEqual(await calls[1]?.json(), { requestId: 'req-2', input: legInput })
})

test('posts a new Wheel position as one atomic cycle-and-leg request', async () => {
  const calls: Request[] = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init))
    return response({ cycle: { id: 'cycle-1' }, leg: { id: 'leg-1' } })
  }

  const position = await createWheelPosition({
    cycle: { requestId: 'req-cycle', symbol: 'qqq', strategy: 'CASH_SECURED_PUT' },
    leg: { requestId: 'req-leg', input: legInput },
  }, fetcher)

  assert.deepEqual(position, { cycle: { id: 'cycle-1' }, leg: { id: 'leg-1' } })
  assert.equal(calls[0]?.url, 'http://localhost/api/wheel/positions')
  assert.deepEqual(await calls[0]?.json(), {
    cycle: { requestId: 'req-cycle', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' },
    leg: { requestId: 'req-leg', input: legInput },
  })
})

test('posts lifecycle events and settings using the local JSON API', async () => {
  const calls: Request[] = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init))
    return response({ ok: true })
  }

  await recordWheelLegEvent('leg-1', { requestId: 'req-3', event: 'CLOSED', optionPriceCents: 125, feesCents: 4, note: '50%止盈' }, fetcher)
  await saveWheelSettings({ requestId: 'req-4', dteMin: 30, dteMax: 45, profitTargetBps: 5000 }, fetcher)

  assert.equal(calls[0]?.url, 'http://localhost/api/wheel/legs/leg-1/events')
  assert.equal(calls[1]?.method, 'PUT')
  assert.equal(calls[1]?.url, 'http://localhost/api/wheel/settings')
})

test('reads the latest seven observations and appends a local observation with the exact contract', async () => {
  const calls: Request[] = []
  const observation = {
    id: 'observation-1', legId: 'leg-1', observedAt: '2026-08-19T14:01:00.000Z',
    marketDataAt: '2026-08-19T14:00:00.000Z', underlyingPriceCents: 43_750,
    optionMarkPriceCents: 125, dteRemaining: 34, estimatedCloseFeesCents: 4,
    underlyingSource: 'MANUAL', disciplineStatus: 'ON_PLAN', note: '按计划观察',
    ...observationProvenance,
    metrics: {
      optionUnrealizedPnlCents: 12_446, stockUnrealizedPnlCents: null,
      combinedUnrealizedPnlCents: 12_446, targetProgressBps: 5_000,
      profitTargetReached: true, strikeDistanceBps: 174,
    },
    flags: [],
  } as const
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new Request(input, init))
    return response(calls.length === 1 ? { observations: [observation] } : observation)
  }

  const listed = await requestWheelLegObservations('leg/1', 7, fetcher)
  const saved = await appendWheelLegObservation('leg/1', {
    requestId: 'observation-request', marketDataAt: '2026-08-19T14:00:00.000Z',
    underlyingPriceCents: 43_750, optionMarkPriceCents: 125, dteRemaining: 34,
    estimatedCloseFeesCents: 4, underlyingSource: 'MANUAL', disciplineStatus: 'ON_PLAN', note: '按计划观察',
  }, fetcher)

  assert.deepEqual(listed, { observations: [observation] })
  assert.deepEqual(saved, observation)
  assert.equal(calls[0]?.url, 'http://localhost/api/wheel/legs/leg%2F1/observations?limit=7')
  assert.equal(calls[1]?.method, 'POST')
  assert.equal(calls[1]?.url, 'http://localhost/api/wheel/legs/leg%2F1/observations')
  assert.deepEqual(await calls[1]?.json(), {
    requestId: 'observation-request', marketDataAt: '2026-08-19T14:00:00.000Z',
    underlyingPriceCents: 43_750, optionMarkPriceCents: 125, dteRemaining: 34,
    estimatedCloseFeesCents: 4, underlyingSource: 'MANUAL', disciplineStatus: 'ON_PLAN', note: '按计划观察',
  })
})

test('turns malformed and failed responses into a typed request error', async () => {
  const malformed: typeof fetch = async () => new Response('not-json', { status: 502 })
  await assert.rejects(() => requestWheelWorkspace('QQQ', 20, malformed), (error: unknown) => {
    assert.ok(error instanceof WheelRequestError)
    assert.equal(error.status, 502)
    return true
  })

  const missingData: typeof fetch = async () => new Response(JSON.stringify({ success: true }), { status: 200 })
  await assert.rejects(() => requestWheelWorkspace('QQQ', 20, missingData), (error: unknown) => {
    assert.ok(error instanceof WheelRequestError)
    assert.match(error.message, /无效数据/)
    return true
  })
})
