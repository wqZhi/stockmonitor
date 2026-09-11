import assert from 'node:assert/strict'
import test from 'node:test'

import {
  calculateWheelMonitoring,
  type WheelMonitoringInput,
} from './monitoring.ts'

const now = new Date('2026-08-19T16:00:00.000Z')

const baseInput: WheelMonitoringInput = {
  strategy: 'CASH_SECURED_PUT',
  contracts: 1,
  openOptionPriceCents: 250,
  openingFeesCents: 50,
  strikePriceCents: 43_000,
  profitTargetPriceCents: 125,
  currentUnderlyingPriceCents: 42_000,
  optionMarkPriceCents: 125,
  estimatedCloseFeesCents: 4,
  dteRemaining: 7,
  marketDataAt: '2026-08-19T16:00:00.000Z',
  underlyingSource: 'ALPACA_INDICATIVE',
  disciplineStatus: 'ON_PLAN',
}

test('calculates CSP monitoring values in integer cents and bps', () => {
  const result = calculateWheelMonitoring(baseInput, now)

  assert.equal(result.optionUnrealizedPnlCents, 12_446)
  assert.equal(result.stockUnrealizedPnlCents, null)
  assert.equal(result.combinedUnrealizedPnlCents, 12_446)
  assert.equal(result.targetProgressBps, 10_000)
  assert.equal(result.strikeDistanceBps, -232)
  assert.deepEqual(result.flags.map(({ code }) => code), [
    'PROFIT_TARGET_REACHED',
    'STRIKE_CROSSED',
    'EXPIRY_NEAR',
  ])
})

test('calculates covered-call option, stock, and combined monitoring separately', () => {
  const result = calculateWheelMonitoring({
    ...baseInput,
    strategy: 'COVERED_CALL',
    openOptionPriceCents: 180,
    strikePriceCents: 46_000,
    shareCostCents: 43_500,
    profitTargetPriceCents: 90,
    currentUnderlyingPriceCents: 47_000,
    optionMarkPriceCents: 100,
    estimatedCloseFeesCents: 0,
    dteRemaining: 20,
  }, now)

  assert.equal(result.optionUnrealizedPnlCents, 7_950)
  assert.equal(result.stockUnrealizedPnlCents, 350_000)
  assert.equal(result.combinedUnrealizedPnlCents, 357_950)
  assert.equal(result.targetProgressBps, 8_888)
  assert.equal(result.strikeDistanceBps, 217)
  assert.deepEqual(result.flags.map(({ code }) => code), ['STRIKE_CROSSED'])
})

test('returns null rather than fake zero when monitoring inputs are unknown', () => {
  const csp = calculateWheelMonitoring({
    ...baseInput,
    optionMarkPriceCents: undefined,
    dteRemaining: undefined,
    marketDataAt: undefined,
    disciplineStatus: undefined,
  }, now)

  assert.equal(csp.optionUnrealizedPnlCents, null)
  assert.equal(csp.stockUnrealizedPnlCents, null)
  assert.equal(csp.combinedUnrealizedPnlCents, null)
  assert.equal(csp.targetProgressBps, null)
  assert.deepEqual(csp.flags.map(({ code }) => code), [
    'STRIKE_CROSSED',
    'OPTION_MARK_UNKNOWN',
    'DTE_UNKNOWN',
    'MARKET_DATA_UNKNOWN',
    'DISCIPLINE_UNKNOWN',
  ])

  const call = calculateWheelMonitoring({
    ...baseInput,
    strategy: 'COVERED_CALL',
    currentUnderlyingPriceCents: 44_000,
    shareCostCents: undefined,
  }, now)
  assert.equal(call.optionUnrealizedPnlCents, 12_446)
  assert.equal(call.stockUnrealizedPnlCents, null)
  assert.equal(call.combinedUnrealizedPnlCents, null)
  assert.ok(call.flags.some(({ code }) => code === 'SHARE_COST_UNKNOWN'))
})

test('keeps target progress honest before and beyond the target boundary', () => {
  const losing = calculateWheelMonitoring({
    ...baseInput,
    currentUnderlyingPriceCents: 44_000,
    optionMarkPriceCents: 300,
    dteRemaining: 20,
  }, now)
  assert.equal(losing.optionUnrealizedPnlCents, -5_054)
  assert.equal(losing.targetProgressBps, -4_000)
  assert.equal(losing.flags.some(({ code }) => code === 'PROFIT_TARGET_REACHED'), false)

  const worthless = calculateWheelMonitoring({
    ...baseInput,
    currentUnderlyingPriceCents: 44_000,
    optionMarkPriceCents: 0,
    dteRemaining: 20,
  }, now)
  assert.equal(worthless.targetProgressBps, 20_000)
  assert.ok(worthless.flags.some(({ code }) => code === 'PROFIT_TARGET_REACHED'))

  const noTargetRange = calculateWheelMonitoring({
    ...baseInput,
    openOptionPriceCents: 0,
    profitTargetPriceCents: 0,
    optionMarkPriceCents: 0,
  }, now)
  assert.equal(noTargetRange.targetProgressBps, null)
})

test('classifies time, expiry, and discipline flags without trade instructions', () => {
  const result = calculateWheelMonitoring({
    ...baseInput,
    currentUnderlyingPriceCents: 44_000,
    optionMarkPriceCents: 200,
    dteRemaining: 0,
    marketDataAt: '2026-08-18T14:59:59.000Z',
    disciplineStatus: 'REVIEW_NEEDED',
  }, now)

  assert.deepEqual(result.flags.map(({ code }) => code), [
    'EXPIRY_DUE',
    'MARKET_DATA_STALE',
    'DISCIPLINE_REVIEW',
  ])
  const copy = result.flags.map(({ label, detail }) => `${label} ${detail}`).join(' ')
  assert.doesNotMatch(copy, /下单|买入|卖出|平仓|滚动|保证|必须持有/)
  assert.equal(Object.isFrozen(result), true)
  assert.equal(Object.isFrozen(result.flags), true)
  assert.ok(result.flags.every(Object.isFrozen))

  const future = calculateWheelMonitoring({
    ...baseInput,
    currentUnderlyingPriceCents: 44_000,
    optionMarkPriceCents: 200,
    dteRemaining: 20,
    marketDataAt: '2026-08-19T16:10:01.000Z',
  }, now)
  assert.ok(future.flags.some(({ code }) => code === 'MARKET_DATA_FUTURE'))

  const deviated = calculateWheelMonitoring({
    ...baseInput,
    currentUnderlyingPriceCents: 44_000,
    optionMarkPriceCents: 200,
    dteRemaining: 20,
    disciplineStatus: 'DEVIATED',
  }, now)
  assert.ok(deviated.flags.some(({ code }) => code === 'DISCIPLINE_DEVIATED'))
})

test('rejects unsafe numeric boundaries instead of overflowing calculations', () => {
  assert.throws(() => calculateWheelMonitoring({ ...baseInput, contracts: 0 }, now), /contracts/)
  assert.throws(() => calculateWheelMonitoring({ ...baseInput, currentUnderlyingPriceCents: 0 }, now), /currentUnderlyingPriceCents/)
  assert.throws(() => calculateWheelMonitoring({ ...baseInput, optionMarkPriceCents: -1 }, now), /optionMarkPriceCents/)
  assert.throws(() => calculateWheelMonitoring({ ...baseInput, dteRemaining: -1 }, now), /dteRemaining/)
  assert.throws(() => calculateWheelMonitoring({ ...baseInput, openOptionPriceCents: Number.MAX_SAFE_INTEGER, contracts: 2 }, now), /安全整数范围/)
})
