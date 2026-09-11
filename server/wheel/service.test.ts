import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteWheelRepository } from '../db/wheel-repository.ts'
import { WheelService, WheelServiceError } from './service.ts'

const requestId = (suffix: string) => `123e4567-e89b-42d3-a456-4266141740${suffix}`
const input = {
  strategy: 'CASH_SECURED_PUT' as const, symbol: 'QQQ', contracts: 1, underlyingPriceCents: 44_000,
  strikePriceCents: 43_000, optionPriceCents: 250, bidCents: 225, askCents: 275, limitPriceCents: 250,
  feesCents: 50, dte: 35, deltaBps: -2_000, ivBps: 2_800, ivPercentileBps: 6_500,
  marketDataAt: '2026-08-17T16:00:00.000Z', eventCheck: 'CLEAR' as const, coverageConfirmed: true,
  assignmentPlanConfirmed: true, standardContractConfirmed: true,
}

test('Wheel service blocks unsafe structures, saves reviewable records, and transitions events', () => {
  const service = new WheelService(new SqliteWheelRepository(openSignalDatabase(':memory:')), () => new Date('2026-08-17T16:00:00Z'))
  const cycle = service.createCycle({ requestId: requestId('01'), symbol: 'qqq', strategy: 'CASH_SECURED_PUT' })
  const leg = service.createLeg(cycle.id, { requestId: requestId('02'), input })
  assert.equal(leg.status, 'OPEN')
  assert.equal(service.getWorkspace('QQQ', 20).cycles[0]?.status, 'PUT_OPEN')
  const closed = service.recordEvent(leg.id, { requestId: requestId('03'), event: 'CLOSED', optionPriceCents: 125 })
  assert.equal(closed.status, 'CLOSED')
  assert.equal(service.recordEvent(leg.id, { requestId: requestId('03'), event: 'CLOSED', optionPriceCents: 125 }).status, 'CLOSED')
  assert.throws(() => service.recordEvent(leg.id, { requestId: requestId('03'), event: 'CLOSED', optionPriceCents: 100 }), (error: unknown) => error instanceof WheelServiceError && error.code === 'CONFLICTING_REQUEST')
  assert.throws(() => service.recordEvent(leg.id, { requestId: requestId('04'), event: 'CLOSED' }), WheelServiceError)
})

test('covered-call expiry keeps the underlying shares held', () => {
  const service = new WheelService(new SqliteWheelRepository(openSignalDatabase(':memory:')), () => new Date('2026-08-17T16:00:00Z'))
  const cycle = service.createCycle({ requestId: requestId('21'), symbol: 'QQQ', strategy: 'COVERED_CALL' })
  const leg = service.createLeg(cycle.id, { requestId: requestId('22'), input: {
    ...input, strategy: 'COVERED_CALL', sharesHeld: 100, shareCostCents: 43_000, deltaBps: 2_000,
  } })
  const expired = service.recordEvent(leg.id, { requestId: requestId('23'), event: 'EXPIRED' })
  assert.equal(expired.status, 'EXPIRED')
  assert.equal(expired.realizedNetPnlCents, 24_950)
  assert.equal(service.getWorkspace('QQQ', 20).cycles[0]?.status, 'SHARES_HELD')
})

test('a CSP assignment can continue as a Covered Call in the same cycle', () => {
  const repository = new SqliteWheelRepository(openSignalDatabase(':memory:'))
  const service = new WheelService(repository, () => new Date('2026-08-17T16:00:00Z'))
  const cycle = service.createCycle({ requestId: requestId('31'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' })
  const put = service.createLeg(cycle.id, { requestId: requestId('32'), input })
  service.recordEvent(put.id, { requestId: requestId('33'), event: 'ASSIGNED' })
  const call = service.createLeg(cycle.id, { requestId: requestId('34'), input: {
    ...input, strategy: 'COVERED_CALL', sharesHeld: undefined, shareCostCents: undefined, deltaBps: 2_000,
  } })
  assert.equal(call.strategy, 'COVERED_CALL')
  assert.equal(repository.findLeg(call.id)?.input.shareCostCents, 42_751)
  assert.equal(service.getWorkspace('QQQ', 20).legs[0]?.status, 'OPEN')
  assert.equal(service.getWorkspace('QQQ', 20).cycles[0]?.status, 'CALL_OPEN')
})

test('called-away Covered Call realizes option premium and underlying share gain', () => {
  const service = new WheelService(new SqliteWheelRepository(openSignalDatabase(':memory:')), () => new Date('2026-08-17T16:00:00Z'))
  const cycle = service.createCycle({ requestId: requestId('61'), symbol: 'QQQ', strategy: 'COVERED_CALL' })
  const call = service.createLeg(cycle.id, { requestId: requestId('62'), input: {
    ...input, strategy: 'COVERED_CALL', strikePriceCents: 44_000, sharesHeld: 100,
    shareCostCents: 43_000, deltaBps: 2_000,
  } })
  const calledAway = service.recordEvent(call.id, { requestId: requestId('63'), event: 'CALLED_AWAY' })

  assert.equal(calledAway.status, 'CALLED_AWAY')
  assert.equal(calledAway.realizedNetPnlCents, 124_950)
  assert.equal(service.getWorkspace('QQQ', 20).cycles[0]?.status, 'CASH')
})

test('Wheel service rejects a hard-blocked CSP and conflicting idempotency requests', () => {
  const service = new WheelService(new SqliteWheelRepository(openSignalDatabase(':memory:')))
  const cycle = service.createCycle({ requestId: requestId('11'), symbol: 'SPY', strategy: 'CASH_SECURED_PUT' })
  assert.throws(() => service.createLeg(cycle.id, { requestId: requestId('12'), input: { ...input, symbol: 'SPY', contracts: 0 } }), (error: unknown) => error instanceof WheelServiceError && error.code === 'CHECK_BLOCKED')
  assert.throws(() => service.createCycle({ requestId: requestId('11'), symbol: 'SPY', strategy: 'COVERED_CALL' }), (error: unknown) => error instanceof WheelServiceError && error.code === 'CONFLICTING_REQUEST')
})

test('Wheel service creates a new cycle and first leg atomically and idempotently', () => {
  const service = new WheelService(new SqliteWheelRepository(openSignalDatabase(':memory:')), () => new Date('2026-08-17T16:00:00Z'))
  const position = service.createCycleAndLeg({ requestId: requestId('41'), symbol: 'qqq', strategy: 'CASH_SECURED_PUT' }, { requestId: requestId('42'), input })
  const repeated = service.createCycleAndLeg({ requestId: requestId('41'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, { requestId: requestId('42'), input })
  assert.equal(position.cycle.id, repeated.cycle.id)
  assert.equal(position.leg.id, repeated.leg.id)
  assert.equal(service.getWorkspace('QQQ', 20).cycles.length, 1)
  assert.equal(service.getWorkspace('QQQ', 20).legs.length, 1)
  assert.throws(() => service.createCycleAndLeg({ requestId: requestId('41'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT', notes: 'drift' }, { requestId: requestId('42'), input }), (error: unknown) => error instanceof WheelServiceError && error.code === 'CONFLICTING_REQUEST')
  assert.throws(() => service.createCycleAndLeg({ requestId: requestId('43'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, { requestId: requestId('44'), input: { ...input, symbol: 'SPY' } }), (error: unknown) => error instanceof WheelServiceError && error.code === 'INVALID_INPUT')
})

test('Wheel settings reject values outside the persisted v14 contract', () => {
  const service = new WheelService(new SqliteWheelRepository(openSignalDatabase(':memory:')))
  assert.throws(() => service.saveSettings({ requestId: requestId('51'), deltaMinBps: 0 }), (error: unknown) => error instanceof WheelServiceError && error.code === 'INVALID_INPUT')
  assert.throws(() => service.saveSettings({ requestId: requestId('52'), dteMax: 366 }), (error: unknown) => error instanceof WheelServiceError && error.code === 'INVALID_INPUT')
})

test('Wheel service records immutable observation metrics and flags without changing the leg', () => {
  const repository = new SqliteWheelRepository(openSignalDatabase(':memory:'))
  const service = new WheelService(repository, () => new Date('2026-08-18T16:00:00.000Z'))
  const cycle = service.createCycle({ requestId: requestId('71'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' })
  const leg = service.createLeg(cycle.id, { requestId: requestId('72'), input })
  const result = service.recordObservation(leg.id, {
    requestId: requestId('73'), marketDataAt: '2026-08-18T15:59:00.000Z', underlyingPriceCents: 42_900,
    optionMarkPriceCents: 125, dteRemaining: 7, estimatedCloseFeesCents: 4,
    underlyingSource: 'ALPACA_INDICATIVE', disciplineStatus: 'ON_PLAN', note: '按计划观察',
  })

  assert.equal(result.created, true)
  assert.equal(result.observation.observedAt, '2026-08-18T16:00:00.000Z')
  assert.equal(result.observation.metrics.optionUnrealizedPnlCents, 12_446)
  assert.equal(result.observation.metrics.profitTargetReached, true)
  assert.equal(result.observation.metrics.targetProgressBps, 10_000)
  assert.deepEqual(result.observation.flags.map(({ code }) => code), ['PROFIT_TARGET_REACHED', 'STRIKE_CROSSED', 'EXPIRY_NEAR'])
  assert.equal(Object.isFrozen(result.observation), true)
  assert.equal(Object.isFrozen(result.observation.metrics), true)
  assert.equal(Object.isFrozen(result.observation.flags), true)
  assert.equal(repository.findLeg(leg.id)?.status, 'OPEN')
})

test('Wheel observation service is request-idempotent, rejects drift, and keeps unknown DTE honest', () => {
  const repository = new SqliteWheelRepository(openSignalDatabase(':memory:'))
  const service = new WheelService(repository, () => new Date('2026-08-19T16:00:00.000Z'))
  const cycle = service.createCycle({ requestId: requestId('81'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' })
  const leg = service.createLeg(cycle.id, { requestId: requestId('82'), input })
  const request = { requestId: requestId('83'), marketDataAt: '2026-08-18T15:59:00.000Z', underlyingPriceCents: 44_000 }
  const first = service.recordObservation(leg.id, request)
  const retry = service.recordObservation(leg.id, request)

  assert.equal(retry.created, false)
  assert.equal(retry.observation.id, first.observation.id)
  assert.equal(retry.observation.dteRemaining, undefined)
  assert.equal(retry.observation.metrics.optionUnrealizedPnlCents, null)
  assert.deepEqual(retry.observation.flags.map(({ code }) => code), ['OPTION_MARK_UNKNOWN', 'DTE_UNKNOWN', 'MARKET_DATA_STALE', 'DISCIPLINE_UNKNOWN'])
  assert.throws(() => service.recordObservation(leg.id, { ...request, underlyingPriceCents: 43_000 }),
    (error: unknown) => error instanceof WheelServiceError && error.code === 'CONFLICTING_REQUEST')
})

test('Wheel observation service rejects future, invalid, and non-OPEN observations', () => {
  const repository = new SqliteWheelRepository(openSignalDatabase(':memory:'))
  const service = new WheelService(repository, () => new Date('2026-08-18T16:00:00.000Z'))
  const cycle = service.createCycle({ requestId: requestId('91'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' })
  const leg = service.createLeg(cycle.id, { requestId: requestId('92'), input })
  assert.throws(() => service.recordObservation(leg.id, {
    requestId: requestId('93'), marketDataAt: '2026-08-18T16:05:01.000Z', underlyingPriceCents: 44_000,
  }), (error: unknown) => error instanceof WheelServiceError && error.code === 'INVALID_INPUT')
  assert.throws(() => service.recordObservation(leg.id, {
    requestId: requestId('94'), marketDataAt: 'not-a-date', underlyingPriceCents: 44_000,
  }), (error: unknown) => error instanceof WheelServiceError && error.code === 'INVALID_INPUT')
  service.recordEvent(leg.id, { requestId: requestId('95'), event: 'CLOSED', optionPriceCents: 100 })
  assert.throws(() => service.recordObservation(leg.id, {
    requestId: requestId('96'), marketDataAt: '2026-08-18T16:00:00.000Z', underlyingPriceCents: 44_000,
  }), (error: unknown) => error instanceof WheelServiceError && error.code === 'LEG_NOT_OBSERVABLE')
  assert.deepEqual(service.getObservations(leg.id, 20), [])
})
