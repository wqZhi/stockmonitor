import assert from 'node:assert/strict'
import test from 'node:test'

import type { WheelLegInput } from '../../api/wheel.ts'
import type { WheelOptionCandidate } from '../../api/wheelMarket.ts'
import type { WheelEvaluation } from './domain.ts'
import {
  WHEEL_GUIDED_STEPS,
  buildCandidateView,
  buildWheelLearningSummary,
  createWheelExperienceState,
  setWheelExperienceMode,
} from './guided.ts'

const baseInput: WheelLegInput = {
  strategy: 'CASH_SECURED_PUT', symbol: 'QQQ', contracts: 1,
  underlyingPriceCents: 44_000, strikePriceCents: 43_000, optionPriceCents: 250,
  bidCents: 225, askCents: 275, limitPriceCents: 250, feesCents: 50,
  dte: 35, deltaBps: -2_000, ivBps: 2_800, ivPercentileBps: 6_500,
  eventCheck: 'CLEAR', coverageConfirmed: true, assignmentPlanConfirmed: true,
  standardContractConfirmed: true,
}

function option(index: number, overrides: Partial<WheelOptionCandidate> = {}): WheelOptionCandidate {
  return {
    optionSymbol: `QQQ260918P00${String(40000 + index).padStart(5, '0')}`,
    type: 'put', size: 100, feed: 'indicative', strategy: 'CASH_SECURED_PUT',
    expirationDate: '2026-09-18', dte: 35, strikePriceCents: 40_000 + index,
    bidCents: 200, askCents: 220, deltaBps: -2_000, ivBps: 2_800,
    quoteAt: '2026-08-19T14:00:00.000Z',
    ...overrides,
  }
}

const quoteNow = new Date('2026-08-19T15:00:00.000Z')

const evaluation: WheelEvaluation = {
  status: 'READY', ready: true, ruleVersion: 'wheel-paper-v1', checks: [],
  calculation: {
    strategy: 'CASH_SECURED_PUT', contracts: 1, sharesRequired: 100,
    grossPremiumCents: 25_000, netPremiumCents: 24_950,
    collateralCents: 4_300_000, breakevenPriceCents: 42_750,
    assignmentCostCents: 42_750, profitTargetPriceCents: 125,
    simpleAnnualizedBps: 605, maxProfitCents: 24_950, theoreticalMaxLossCents: 4_275_050,
  },
}

test('experience state defaults to GUIDED and keeps the selected contract across mode switches', () => {
  const selected = createWheelExperienceState('QQQ-contract')
  const quick = setWheelExperienceMode(selected, 'QUICK')
  const guided = setWheelExperienceMode(quick, 'GUIDED')

  assert.deepEqual(selected, { mode: 'GUIDED', selectedOptionSymbol: 'QQQ-contract' })
  assert.deepEqual(quick, { mode: 'QUICK', selectedOptionSymbol: 'QQQ-contract' })
  assert.deepEqual(guided, selected)
  assert.notEqual(quick, selected)
})

test('guided learning flow exposes six stable, immutable steps', () => {
  assert.equal(WHEEL_GUIDED_STEPS.length, 6)
  assert.deepEqual(WHEEL_GUIDED_STEPS.map((step) => step.id), [
    'CHOOSE_STRATEGY', 'CHOOSE_SYMBOL', 'CHOOSE_CONTRACT', 'UNDERSTAND_TRADE', 'SIMULATE', 'REVIEW',
  ])
  assert.ok(WHEEL_GUIDED_STEPS.every((step, index) => step.number === index + 1 && step.title.trim().length > 0))
  assert.equal(Object.isFrozen(WHEEL_GUIDED_STEPS), true)
  assert.ok(WHEEL_GUIDED_STEPS.every(Object.isFrozen))
})

test('candidate view requires matching strategy, option type, and inclusive absolute Delta range', () => {
  const selected = option(1)
  const result = buildCandidateView([
    option(0, { deltaBps: -1_499 }),
    selected,
    option(2, { deltaBps: -2_500 }),
    option(3, { deltaBps: -2_501 }),
    option(4, { type: 'call' }),
    option(5, { strategy: 'COVERED_CALL' }),
  ], 'CASH_SECURED_PUT', selected.optionSymbol, quoteNow)

  assert.deepEqual(result.visible.map((candidate) => candidate.optionSymbol), [selected.optionSymbol, option(2).optionSymbol])
  assert.equal(result.totalEligible, 2)
  assert.equal(result.selectedOptionSymbol, selected.optionSymbol)
  assert.equal(result.countLabel, '2 个符合条件的 Put 候选')
})

test('candidate view caps visible rows at 24, reports the honest total, and clears a missing selection', () => {
  const candidates = Array.from({ length: 30 }, (_, index) => option(index))
  const result = buildCandidateView(candidates, 'CASH_SECURED_PUT', 'missing-contract', quoteNow)

  assert.equal(result.visible.length, 24)
  assert.equal(result.totalEligible, 30)
  assert.equal(result.countLabel, '30 个符合条件的 Put 候选，显示前 24 个')
  assert.equal(result.selectedOptionSymbol, undefined)
})

test('candidate view keeps an eligible selection visible beyond the first page and labels an empty Call result', () => {
  const candidates = Array.from({ length: 30 }, (_, index) => option(index))
  const selected = candidates[29]
  const selectedView = buildCandidateView(candidates, 'CASH_SECURED_PUT', selected.optionSymbol, quoteNow)
  const emptyCallView = buildCandidateView(candidates, 'COVERED_CALL', undefined, quoteNow)

  assert.equal(selectedView.visible.length, 24)
  assert.equal(selectedView.visible[0], selected)
  assert.equal(selectedView.selectedOptionSymbol, selected.optionSymbol)
  assert.equal(emptyCallView.countLabel, '没有符合条件的 Call 候选')
  assert.deepEqual(createWheelExperienceState('   '), { mode: 'GUIDED' })
})

test('candidate view excludes stale or invalid quotes instead of offering them for selection', () => {
  const result = buildCandidateView([
    option(1, { quoteAt: '2026-08-18T14:59:59.000Z' }),
    option(2, { quoteAt: 'invalid' }),
    option(3, { quoteAt: '2026-08-19T14:59:00.000Z' }),
  ], 'CASH_SECURED_PUT', option(1).optionSymbol, quoteNow)

  assert.deepEqual(result.visible.map((candidate) => candidate.optionSymbol), [option(3).optionSymbol])
  assert.equal(result.totalEligible, 1)
  assert.equal(result.staleCount, 2)
  assert.equal(result.selectedOptionSymbol, undefined)
  assert.match(result.countLabel, /2 个候选行情已过期/)
})

test('learning summary reuses the evaluation calculation and gives exactly three Chinese CSP scenarios', () => {
  const result = buildWheelLearningSummary(baseInput, evaluation, 5_000_000)

  assert.equal(result.capital.requiredCents, evaluation.calculation?.collateralCents)
  assert.equal(result.capital.buyingPowerCents, 5_000_000)
  assert.equal(result.capital.sufficient, true)
  assert.match(result.capital.label, /\$43,000\.00/)
  assert.equal(result.scenarios.length, 3)
  assert.deepEqual(result.scenarios.map((scenario) => scenario.title), ['上涨或横盘', '跌破行权价', '提前管理'])
  assert.ok(result.scenarios.every((scenario) => /[\u3400-\u9fff]/u.test(scenario.detail)))
  assert.match(result.disclaimer, /不保证收益/)
})

test('learning summary stays honest when calculation and buying power are unknown', () => {
  const result = buildWheelLearningSummary(baseInput, { ...evaluation, calculation: null }, undefined)

  assert.equal(result.capital.requiredCents, null)
  assert.equal(result.capital.buyingPowerCents, null)
  assert.equal(result.capital.sufficient, null)
  assert.match(result.capital.label, /待完整输入后计算/)
  assert.doesNotMatch(result.capital.label, /\$0(?:\.00)?/)
  assert.equal(result.scenarios.length, 3)
  assert.ok(result.scenarios.every((scenario) => !scenario.detail.includes('$0.00')))
})

test('capital summary distinguishes unknown account data from insufficient buying power', () => {
  const unknownAccount = buildWheelLearningSummary(baseInput, evaluation)
  const insufficientAccount = buildWheelLearningSummary(baseInput, evaluation, 1_000_000)

  assert.equal(unknownAccount.capital.sufficient, null)
  assert.match(unknownAccount.capital.label, /购买力未知/)
  assert.equal(insufficientAccount.capital.sufficient, false)
  assert.match(insufficientAccount.capital.label, /覆盖不足/)
})

test('covered-call learning summary uses the three corresponding Chinese outcomes', () => {
  const result = buildWheelLearningSummary(
    { ...baseInput, strategy: 'COVERED_CALL', sharesHeld: 100, shareCostCents: 42_000, deltaBps: 2_000 },
    { ...evaluation, calculation: { ...evaluation.calculation!, strategy: 'COVERED_CALL', maxProfitCents: 125_000 } },
    5_000_000,
  )

  assert.deepEqual(result.scenarios.map((scenario) => scenario.title), ['低于行权价', '高于行权价', '提前管理'])
  assert.equal(result.scenarios.length, 3)
  assert.match(result.disclaimer, /模拟/)
})

test('covered-call scenarios never invent profit or target amounts when they are unavailable', () => {
  const input = { ...baseInput, strategy: 'COVERED_CALL' as const, sharesHeld: 100, shareCostCents: 42_000, deltaBps: 2_000 }
  const noCalculation = buildWheelLearningSummary(input, { ...evaluation, calculation: null })
  const noMaxProfit = buildWheelLearningSummary(input, {
    ...evaluation,
    calculation: { ...evaluation.calculation!, strategy: 'COVERED_CALL', maxProfitCents: null },
  })

  assert.ok(noCalculation.scenarios.every((scenario) => !scenario.detail.includes('$0.00')))
  assert.match(noCalculation.scenarios[1].detail, /尚待|才能估算/)
  assert.match(noMaxProfit.scenarios[1].detail, /才能估算/)
})
