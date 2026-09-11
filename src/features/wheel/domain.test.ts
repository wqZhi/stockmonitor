import assert from 'node:assert/strict'
import test from 'node:test'

import { calculateWheelLeg, evaluateWheelLeg, transitionWheelLeg, type WheelRuleSettings } from './domain.ts'
import type { WheelLegInput } from '../../api/wheel.ts'

const baseInput: WheelLegInput = {
  strategy: 'CASH_SECURED_PUT', symbol: 'QQQ', contracts: 1,
  underlyingPriceCents: 44_000, strikePriceCents: 43_000, optionPriceCents: 250,
  bidCents: 225, askCents: 275, limitPriceCents: 250, feesCents: 50,
  dte: 35, deltaBps: -2_000, ivBps: 2_800, ivPercentileBps: 6_500,
  eventCheck: 'CLEAR', coverageConfirmed: true, assignmentPlanConfirmed: true,
  standardContractConfirmed: true,
}

const settings: WheelRuleSettings = {
  dteMin: 30, dteMax: 45, deltaMinBps: 1_500, deltaMaxBps: 2_500,
  ivMinBps: 2_000, ivMaxBps: 3_500, profitTargetBps: 5_000,
}

test('calculates a cash-secured put in integer cents', () => {
  const result = calculateWheelLeg(baseInput, settings)
  assert.equal(result.grossPremiumCents, 25_000)
  assert.equal(result.netPremiumCents, 24_950)
  assert.equal(result.collateralCents, 4_300_000)
  assert.equal(result.breakevenPriceCents, 42_750)
  assert.equal(result.profitTargetPriceCents, 125)
  assert.equal(result.simpleAnnualizedBps, 605)
})

test('keeps unverified manual CSP coverage reviewable for local simulation', () => {
  const evaluation = evaluateWheelLeg({ ...baseInput, coverageConfirmed: false }, new Date('2026-08-17T12:00:00Z'), settings)
  assert.equal(evaluation.status, 'REVIEW')
  assert.ok(evaluation.checks.some((check) => check.code === 'CASH_COVERAGE' && check.severity === 'UNKNOWN'))
  assert.equal(Object.isFrozen(evaluation), true)
  assert.equal(Object.isFrozen(evaluation.checks), true)
})

test('keeps missing manual quote details and assignment plan reviewable', () => {
  const evaluation = evaluateWheelLeg({
    ...baseInput,
    bidCents: 0,
    askCents: 0,
    limitPriceCents: 0,
    assignmentPlanConfirmed: false,
    standardContractConfirmed: false,
  }, new Date('2026-08-17T12:00:00Z'), settings)
  assert.equal(evaluation.status, 'REVIEW')
  assert.ok(evaluation.checks.some((check) => check.code === 'QUOTE' && check.severity === 'UNKNOWN'))
  assert.ok(evaluation.checks.some((check) => check.code === 'ASSIGNMENT_PLAN' && check.severity === 'UNKNOWN'))
  assert.ok(!evaluation.checks.some((check) => check.code === 'STANDARD_CONTRACT' && check.severity === 'BLOCK'))
})

test('keeps missing optional market metrics reviewable instead of silently passing', () => {
  const evaluation = evaluateWheelLeg({ ...baseInput, deltaBps: 0, ivBps: 0, ivPercentileBps: 0, marketDataAt: undefined }, new Date('2026-08-17T12:00:00Z'), settings)
  assert.equal(evaluation.status, 'REVIEW')
  assert.ok(evaluation.checks.some((check) => check.code === 'DELTA' && check.severity === 'UNKNOWN'))
  assert.ok(evaluation.checks.some((check) => check.code === 'MARKET_DATA' && check.severity === 'UNKNOWN'))
})

test('supports covered-call collateral and assignment math', () => {
  const input: WheelLegInput = {
    ...baseInput, strategy: 'COVERED_CALL', strikePriceCents: 46_000,
    optionPriceCents: 180, bidCents: 160, askCents: 200, limitPriceCents: 180,
    sharesHeld: 100, shareCostCents: 43_500, deltaBps: 2_000, marketDataAt: '2026-08-17T12:00:00Z',
  }
  const result = calculateWheelLeg(input, settings)
  assert.equal(result.collateralCents, 4_350_000)
  assert.equal(result.breakevenPriceCents, 43_320)
  assert.equal(result.maxProfitCents, 267_950)
  assert.equal(evaluateWheelLeg(input, new Date('2026-08-17T12:00:00Z'), settings).status, 'READY')
})

test('allows only strategy-compatible lifecycle events', () => {
  assert.deepEqual(transitionWheelLeg('OPEN', 'ASSIGNED', 'CASH_SECURED_PUT'), { legStatus: 'ASSIGNED', cycleStatus: 'SHARES_HELD' })
  assert.deepEqual(transitionWheelLeg('OPEN', 'CALLED_AWAY', 'COVERED_CALL'), { legStatus: 'CALLED_AWAY', cycleStatus: 'CASH' })
  assert.deepEqual(transitionWheelLeg('OPEN', 'EXPIRED', 'COVERED_CALL'), { legStatus: 'EXPIRED', cycleStatus: 'SHARES_HELD' })
  assert.throws(() => transitionWheelLeg('OPEN', 'CALLED_AWAY', 'CASH_SECURED_PUT'), /不适用于/)
  assert.throws(() => transitionWheelLeg('CLOSED', 'EXPIRED', 'CASH_SECURED_PUT'), /当前状态/)
})

test('blocks incomplete covered-call structure and unsafe quote relationships', () => {
  const evaluation = evaluateWheelLeg({
    ...baseInput,
    strategy: 'COVERED_CALL',
    deltaBps: 2_000,
    bidCents: 300,
    askCents: 200,
    limitPriceCents: 350,
    sharesHeld: 0,
    shareCostCents: undefined,
    assignmentPlanConfirmed: false,
  }, new Date('2026-08-17T12:00:00Z'), settings)
  assert.equal(evaluation.status, 'BLOCKED')
  assert.ok(evaluation.checks.some((check) => check.code === 'SHARE_COVERAGE' && check.severity === 'BLOCK'))
  assert.ok(evaluation.checks.some((check) => check.code === 'QUOTE' && check.severity === 'BLOCK'))
  assert.ok(evaluation.checks.some((check) => check.code === 'ASSIGNMENT_PLAN' && check.severity === 'UNKNOWN'))
})

test('classifies stale and pending inputs as reviewable rather than ready', () => {
  const evaluation = evaluateWheelLeg({ ...baseInput, eventCheck: 'PENDING', marketDataAt: '2026-08-15T12:00:00Z' }, new Date('2026-08-17T12:00:00Z'), settings)
  assert.equal(evaluation.status, 'REVIEW')
  assert.ok(evaluation.checks.some((check) => check.code === 'EVENTS' && check.severity === 'UNKNOWN'))
  assert.ok(evaluation.checks.some((check) => check.code === 'MARKET_DATA' && check.severity === 'WARN'))
})
