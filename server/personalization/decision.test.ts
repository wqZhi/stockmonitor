import assert from 'node:assert/strict'
import test from 'node:test'

import { decidePersonalizedAction, PersonalizationDecisionError } from './decision.ts'

const base = {
  requestId: '123e4567-e89b-42d3-a456-426614174000',
  symbol: 'SPY',
  investmentMethod: 'DCA' as const,
  baseContributionCents: 100_000,
  portfolioValueCents: 10_000_000,
  currentPositionBps: 1_000,
  targetPositionBps: 2_000,
  cashLimitCents: 200_000,
  riskTolerance: 'BALANCED' as const,
  maxSingleContributionBps: 200,
}

const market = {
  source: 'OFFICIAL_DASHBOARD' as const,
  generatedAt: '2026-08-14T19:55:00.000Z',
  direction: 'BUY' as const,
  stage: 'CONFIRMED' as const,
  capabilityCoverage: 'FULL' as const,
  ruleValidationStatus: 'UNVALIDATED' as const,
  ruleVersion: 'v0.3-test',
  ruleSnapshot: Object.freeze({ stage: { setupSectors: 3 } }),
}

test('UNVALIDATED DCA is capped at 1x and LONG_TERM_ADD is disabled', () => {
  const dca = decidePersonalizedAction(base, market, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(dca.multiplierBps, 10_000)
  assert.equal(dca.recommendedAmountCents, 100_000)

  const add = decidePersonalizedAction({ ...base, investmentMethod: 'LONG_TERM_ADD' }, market, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(add.multiplierBps, 0)
  assert.equal(add.recommendedAmountCents, 0)
})

test('PRELIMINARY confirmed BUY can use 1.25x but only from the discrete tiers', () => {
  const result = decidePersonalizedAction(base, { ...market, ruleValidationStatus: 'PRELIMINARY' }, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(result.multiplierBps, 12_500)
  assert.ok([0, 5_000, 7_500, 10_000, 12_500].includes(result.multiplierBps))
})

test('portfolio value includes cash: target gap and projected weight keep a fixed denominator', () => {
  const result = decidePersonalizedAction({ ...base, portfolioValueCents: 1_000_000, currentPositionBps: 1_000,
    targetPositionBps: 2_000, baseContributionCents: 100_000, cashLimitCents: 500_000, maxSingleContributionBps: null },
  market, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(result.recommendedAmountCents, 100_000)
  assert.equal(result.projectedPositionBps, 2_000)
})

test('stage, method, and conservative risk apply the approved decision table', () => {
  const now = new Date('2026-08-14T20:00:00.000Z')
  assert.equal(decidePersonalizedAction(base, { ...market, direction: 'SELL', stage: 'SETUP' }, now).multiplierBps, 7_500)
  assert.equal(decidePersonalizedAction(base, { ...market, direction: 'SELL', stage: 'CONFIRMED' }, now).multiplierBps, 5_000)
  assert.equal(decidePersonalizedAction({ ...base, investmentMethod: 'LONG_TERM_ADD' },
    { ...market, ruleValidationStatus: 'PRELIMINARY', direction: 'BUY', stage: 'SETUP' }, now).multiplierBps, 0)
  assert.equal(decidePersonalizedAction({ ...base, riskTolerance: 'CONSERVATIVE' },
    { ...market, ruleValidationStatus: 'PRELIMINARY', direction: 'BUY', stage: 'CONFIRMED' }, now).multiplierBps, 10_000)
})

test('hard limits choose the next lower tier without exceeding cash, target gap, or single-add limit', () => {
  const cashLimited = decidePersonalizedAction({ ...base, cashLimitCents: 80_000 }, market, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(cashLimited.multiplierBps, 7_500)
  assert.equal(cashLimited.recommendedAmountCents, 75_000)

  const atTarget = decidePersonalizedAction({ ...base, currentPositionBps: 2_000 }, market, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(atTarget.multiplierBps, 0)
  assert.equal(atTarget.recommendedAmountCents, 0)
})

test('stale official data degrades DCA to base and disables LONG_TERM_ADD', () => {
  const preliminary = { ...market, ruleValidationStatus: 'PRELIMINARY' as const }
  const staleAt = new Date('2026-08-14T21:00:01.000Z')
  assert.equal(decidePersonalizedAction(base, preliminary, staleAt).multiplierBps, 10_000)
  assert.equal(decidePersonalizedAction({ ...base, investmentMethod: 'LONG_TERM_ADD' }, preliminary, staleAt).multiplierBps, 0)
})

test('non-FULL and non-official inputs are rejected before decision generation', () => {
  assert.throws(
    () => decidePersonalizedAction(base, { ...market, capabilityCoverage: 'QUOTE_ONLY' }, new Date('2026-08-14T20:00:00.000Z')),
    (error: unknown) => error instanceof PersonalizationDecisionError && error.code === 'ASSET_NOT_ELIGIBLE',
  )
  assert.throws(
    () => decidePersonalizedAction(base, { ...market, source: 'SHADOW_CANDIDATE' as never }, new Date('2026-08-14T20:00:00.000Z')),
    (error: unknown) => error instanceof PersonalizationDecisionError && error.code === 'UNTRUSTED_MARKET_SOURCE',
  )
})

test('near-limit portfolio arithmetic stays exact beyond Number safe multiplication', () => {
  const result = decidePersonalizedAction({
    ...base,
    baseContributionCents: 100_000_000,
    portfolioValueCents: 999_999_999_909,
    currentPositionBps: 9_010,
    targetPositionBps: 9_011,
    cashLimitCents: 100_000_000,
    maxSingleContributionBps: null,
  }, market, new Date('2026-08-14T20:00:00.000Z'))
  assert.equal(result.multiplierBps, 7_500)
  assert.equal(result.recommendedAmountCents, 75_000_000)
  assert.equal(result.projectedPositionBps, 9_010)
})
