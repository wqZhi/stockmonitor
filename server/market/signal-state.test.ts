import assert from 'node:assert/strict'
import test from 'node:test'

import { loadRuleConfig } from '../config/rules.ts'
import {
  applyCooldown,
  evaluateConfirmationConditions,
  requiredConfirmationCount,
  resolveStage,
} from './signal-state.ts'
import type { SectorVote } from '../../src/types.ts'

const rules = loadRuleConfig()

function vote(
  direction: 'BUY' | 'SELL' | 'NEUTRAL',
  overrides: Partial<SectorVote> = {},
): SectorVote {
  return { sector: 'volatility', direction, strength: 'NORMAL', label: 'x', ...overrides }
}

function context(overrides: Partial<Parameters<typeof resolveStage>[2]> = {}) {
  return {
    isFresh: true,
    vwapDistance: 1,
    volatilityVote: vote('NEUTRAL'),
    rotationVote: vote('BUY'),
    breadthVote: vote('BUY'),
    ...overrides,
  }
}

test('a first-time SETUP cannot jump straight to CONFIRMED without prior history', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    undefined,
    context(),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'SETUP' })
})

test('a SETUP that meets enough confirmation conditions is promoted to CONFIRMED', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    {
      direction: 'BUY',
      stage: 'SETUP',
      marketDataAt: '2026-07-31T19:55:00.000Z',
      votes: [
        vote('BUY', { sector: 'price', vwapDistance: -1 }),
        vote('BUY', { sector: 'breadth', value: -2 }),
        vote('BUY', { sector: 'rotation', value: -1 }),
        vote('BUY', { sector: 'volatility', value: 30 }),
      ],
    },
    context({
      marketDataAt: '2026-07-31T20:00:00.000Z',
      vwapDistance: 1,
      volatilityVote: vote('NEUTRAL', { value: 20 }),
      rotationVote: vote('BUY', { sector: 'rotation', value: 0 }),
      breadthVote: vote('BUY', { sector: 'breadth', value: -1.5 }),
    }),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'CONFIRMED' })
})

test('a SETUP with only one confirmation condition stays SETUP', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    {
      direction: 'BUY',
      stage: 'SETUP',
      marketDataAt: '2026-07-31T19:55:00.000Z',
      votes: [
        vote('BUY', { sector: 'price', vwapDistance: 1 }),
        vote('BUY', { sector: 'breadth', value: -1 }),
        vote('BUY', { sector: 'rotation', value: 0 }),
        vote('BUY', { sector: 'volatility', value: 20 }),
      ],
    },
    context({
      marketDataAt: '2026-07-31T20:00:00.000Z',
      vwapDistance: -1,
      volatilityVote: vote('BUY', { value: 30 }),
      rotationVote: vote('BUY', { sector: 'rotation', value: 0 }),
      breadthVote: vote('NEUTRAL', { sector: 'breadth', value: -1 }),
    }),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'SETUP' })
})

test('a confirmed episode is not silently downgraded when the next tick is still a setup', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    {
      direction: 'BUY',
      stage: 'CONFIRMED',
      marketDataAt: '2026-07-31T19:55:00.000Z',
      votes: [
        vote('BUY', { sector: 'price', vwapDistance: 1 }),
        vote('NEUTRAL', { sector: 'volatility', value: 20 }),
        vote('BUY', { sector: 'rotation', value: 0 }),
        vote('BUY', { sector: 'breadth', value: -1 }),
      ],
    },
    context({
      marketDataAt: '2026-07-31T20:00:00.000Z',
      vwapDistance: 1,
      volatilityVote: vote('NEUTRAL', { value: 20 }),
      rotationVote: vote('BUY', { sector: 'rotation', value: 0 }),
      breadthVote: vote('BUY', { sector: 'breadth', value: -1 }),
    }),
    rules,
  )

  assert.deepEqual(result, { direction: 'BUY', stage: 'CONFIRMED' })
})

test('weak breadth is not a confirmation unless it improves after Setup', () => {
  const previous = {
    direction: 'BUY' as const,
    stage: 'SETUP' as const,
    marketDataAt: '2026-07-31T19:55:00.000Z',
    votes: [
      vote('BUY', { sector: 'price', vwapDistance: -1 }),
      vote('BUY', { sector: 'breadth', value: -1.46 }),
      vote('SELL', { sector: 'rotation', value: -3.11 }),
      vote('BUY', { sector: 'volatility', value: 49 }),
    ],
  }
  const current = context({
    marketDataAt: '2026-07-31T20:00:00.000Z',
    vwapDistance: 1,
    volatilityVote: vote('BUY', { value: 49 }),
    rotationVote: vote('SELL', { sector: 'rotation', value: -3.11 }),
    breadthVote: vote('BUY', { sector: 'breadth', value: -1.46 }),
  })

  assert.deepEqual(evaluateConfirmationConditions('BUY', current, previous), [
    { id: 'VWAP', met: true },
    { id: 'VOLATILITY_RELIEF', met: false },
    { id: 'ROTATION_OR_BREADTH', met: false },
  ])
  assert.deepEqual(resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 4, sellEvidence: 1 },
    previous,
    current,
    rules,
  ), { direction: 'BUY', stage: 'SETUP' })
})

test('missing volatility readings never count as volatility relief', () => {
  const previous = {
    direction: 'BUY' as const,
    stage: 'SETUP' as const,
    marketDataAt: '2026-07-31T19:55:00.000Z',
    votes: [
      vote('BUY', { sector: 'price', vwapDistance: -1 }),
      vote('NEUTRAL', { sector: 'volatility' }),
      vote('BUY', { sector: 'rotation', value: -1 }),
      vote('BUY', { sector: 'breadth', value: -2 }),
    ],
  }
  const current = context({
    marketDataAt: '2026-07-31T20:00:00.000Z',
    vwapDistance: 1,
    volatilityVote: vote('NEUTRAL', { value: undefined }),
    rotationVote: vote('BUY', { sector: 'rotation', value: -1 }),
    breadthVote: vote('BUY', { sector: 'breadth', value: -2 }),
  })

  assert.equal(
    evaluateConfirmationConditions('BUY', current, previous).find(({ id }) => id === 'VOLATILITY_RELIEF')?.met,
    false,
  )
})

test('the same market-data snapshot cannot promote Setup to Confirmed', () => {
  const previous = {
    direction: 'BUY' as const,
    stage: 'SETUP' as const,
    marketDataAt: '2026-07-31T19:55:00.000Z',
    votes: [
      vote('BUY', { sector: 'price', vwapDistance: -1 }),
      vote('BUY', { sector: 'breadth', value: -2 }),
      vote('BUY', { sector: 'rotation', value: -1 }),
      vote('BUY', { sector: 'volatility', value: 30 }),
    ],
  }
  const current = context({
    marketDataAt: previous.marketDataAt,
    vwapDistance: 1,
    volatilityVote: vote('NEUTRAL', { value: 20 }),
    rotationVote: vote('BUY', { sector: 'rotation', value: 0 }),
    breadthVote: vote('BUY', { sector: 'breadth', value: -1 }),
  })

  assert.deepEqual(resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    previous,
    current,
    rules,
  ), { direction: 'BUY', stage: 'SETUP' })
})

test('downtrend or high-volatility regimes require every post-Setup confirmation', () => {
  const previous = {
    direction: 'BUY' as const,
    stage: 'SETUP' as const,
    marketDataAt: '2026-07-31T19:55:00.000Z',
    votes: [
      vote('BUY', { sector: 'price', vwapDistance: -1 }),
      vote('BUY', { sector: 'breadth', value: -2 }),
      vote('BUY', { sector: 'rotation', value: -1 }),
      vote('BUY', { sector: 'volatility', value: 30 }),
    ],
  }
  const current = context({
    marketDataAt: '2026-07-31T20:00:00.000Z',
    vwapDistance: 1,
    volatilityVote: vote('BUY', { value: 30 }),
    rotationVote: vote('BUY', { sector: 'rotation', value: 0 }),
    breadthVote: vote('BUY', { sector: 'breadth', value: -1 }),
    regime: {
      regime: 'HIGH_VOL_RISK_OFF',
      confidence: 'HIGH',
      basedOn: 'SPY',
      ruleApplicabilityNote: '需要更严格确认',
    },
  })

  assert.deepEqual(resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    previous,
    current,
    rules,
  ), { direction: 'BUY', stage: 'SETUP' })
  assert.equal(requiredConfirmationCount('BUY', current, rules, 3), 3)
})

test('a direction flip while actionable invalidates and freezes the prior direction', () => {
  const result = resolveStage(
    { direction: 'SELL', stage: 'SETUP', buyEvidence: 0, sellEvidence: 3 },
    { direction: 'BUY', stage: 'CONFIRMED' },
    context(),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'INVALIDATED' })
})

test('opposing evidence reaching the configured threshold invalidates a confirmed signal', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: rules.invalidation.opposingSectorCount },
    { direction: 'BUY', stage: 'CONFIRMED' },
    context(),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'INVALIDATED' })
})

test('stale core data invalidates an actionable signal', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    { direction: 'BUY', stage: 'SETUP' },
    context({ isFresh: false }),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'INVALIDATED' })
})

test('evidence weakening below setup level while actionable invalidates rather than silently downgrading', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'WATCH', buyEvidence: 2, sellEvidence: 0 },
    { direction: 'BUY', stage: 'SETUP' },
    context(),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'INVALIDATED' })
})

test('stale core data caps a brand-new setup at WATCH instead of inventing INVALIDATED history', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    undefined,
    context({ isFresh: false }),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'WATCH' })
})

test('candidate confirmation gate can block a new setup without changing legacy freshness input', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    undefined,
    context({ isFresh: true, confirmationAllowed: false }),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'WATCH' })
})

test('a non-actionable previous state (WATCH) does not block a fresh SETUP from forming', () => {
  const result = resolveStage(
    { direction: 'BUY', stage: 'SETUP', buyEvidence: 3, sellEvidence: 0 },
    { direction: 'BUY', stage: 'WATCH' },
    context(),
    rules,
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'SETUP' })
})

test('applyCooldown freezes a candidate transition that arrives before cooldownMinutes elapse', () => {
  const previous = { direction: 'BUY' as const, stage: 'WATCH' as const, loggedAt: '2026-07-31T15:00:00.000Z' }
  const candidate = { direction: 'BUY' as const, stage: 'SETUP' as const }
  const result = applyCooldown(candidate, previous, 10, new Date('2026-07-31T15:05:00.000Z'))
  assert.deepEqual(result, { direction: 'BUY', stage: 'WATCH' })
})

test('applyCooldown lets a candidate transition through once cooldownMinutes have elapsed', () => {
  const previous = { direction: 'BUY' as const, stage: 'WATCH' as const, loggedAt: '2026-07-31T15:00:00.000Z' }
  const candidate = { direction: 'BUY' as const, stage: 'SETUP' as const }
  const result = applyCooldown(candidate, previous, 10, new Date('2026-07-31T15:11:00.000Z'))
  assert.deepEqual(result, { direction: 'BUY', stage: 'SETUP' })
})

test('applyCooldown never blocks a candidate that matches the current state already', () => {
  const previous = { direction: 'BUY' as const, stage: 'WATCH' as const, loggedAt: '2026-07-31T15:00:00.000Z' }
  const candidate = { direction: 'BUY' as const, stage: 'WATCH' as const }
  const result = applyCooldown(candidate, previous, 10, new Date('2026-07-31T15:00:30.000Z'))
  assert.deepEqual(result, { direction: 'BUY', stage: 'WATCH' })
})

test('applyCooldown never delays a safety invalidation', () => {
  const previous = { direction: 'BUY' as const, stage: 'CONFIRMED' as const, loggedAt: '2026-07-31T15:00:00.000Z' }
  const result = applyCooldown(
    { direction: 'BUY', stage: 'INVALIDATED' },
    previous,
    30,
    new Date('2026-07-31T15:00:30.000Z'),
  )
  assert.deepEqual(result, { direction: 'BUY', stage: 'INVALIDATED' })
})

test('applyCooldown is a no-op when there is no prior history', () => {
  const candidate = { direction: 'BUY' as const, stage: 'WATCH' as const }
  const result = applyCooldown(candidate, undefined, 10, new Date('2026-07-31T15:00:00.000Z'))
  assert.deepEqual(result, candidate)
})
