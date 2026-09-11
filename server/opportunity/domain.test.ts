import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createEvidenceSpan,
  createInitialOpportunityState,
  transitionLifecycle,
  transitionMarketState,
  type MarketObservation,
} from './domain.ts'

test('creates immutable evidence spans with source offsets', () => {
  const span = createEvidenceSpan({
    sourceUrl: 'https://www.sec.gov/Archives/edgar/data/example/filing.htm',
    excerpt: 'The Phase 3 study met its primary endpoint.',
    startOffset: 12,
    endOffset: 57,
    fact: 'primaryEndpoint',
  })

  assert.equal(span.startOffset, 12)
  assert.equal(span.endOffset, 57)
  assert.equal(span.fact, 'primaryEndpoint')
  assert.equal(Object.isFrozen(span), true)
  assert.throws(() => {
    ;(span as { excerpt: string }).excerpt = 'mutated'
  }, TypeError)
})

test('allows only the explicit lifecycle graph and keeps transitions immutable', () => {
  const initial = createInitialOpportunityState()
  const verified = transitionLifecycle(initial, { type: 'VERIFY_SOURCE' })
  const qualified = transitionLifecycle(verified, { type: 'QUALIFY' })
  const active = transitionLifecycle(qualified, { type: 'ACTIVATE' })

  assert.equal(initial.lifecycle, 'INGESTED')
  assert.equal(verified.lifecycle, 'VERIFIED')
  assert.equal(qualified.lifecycle, 'QUALIFIED')
  assert.equal(active.lifecycle, 'ACTIVE')
  assert.equal(active.marketState, 'PENDING_DATA')
  assert.equal(active.extensionState, 'UNKNOWN')
  assert.equal(Object.isFrozen(active), true)
  assert.throws(() => transitionLifecycle(initial, { type: 'ACTIVATE' }), /lifecycle transition/i)
  assert.deepEqual(transitionLifecycle(active, { type: 'ACTIVATE' }), active)
})

test('delayed or incomplete market observations cannot claim confirmation or extension', () => {
  const current = createInitialOpportunityState('ACTIVE')
  const delayed: MarketObservation = {
    observedAt: '2026-08-20T14:00:00.000Z',
    sequence: 1,
    freshness: 'DELAYED',
    marketState: 'CONFIRMED',
    extensionState: 'EXTENDED',
  }
  const next = transitionMarketState(current, delayed)

  assert.equal(next.marketState, 'DELAYED')
  assert.equal(next.extensionState, 'UNKNOWN')
  assert.equal(next.marketObservedAt, delayed.observedAt)
})

test('rejects out-of-order market data but accepts an idempotent replay', () => {
  const current = createInitialOpportunityState('ACTIVE')
  const first: MarketObservation = {
    observedAt: '2026-08-20T14:00:00.000Z',
    sequence: 2,
    freshness: 'CURRENT',
    marketState: 'CONFIRMING',
    extensionState: 'MOVING',
  }
  const next = transitionMarketState(current, first)

  assert.deepEqual(transitionMarketState(next, first), next)
  assert.throws(() => transitionMarketState(next, { ...first, sequence: 1, observedAt: '2026-08-20T13:59:00.000Z' }), /out-of-order/i)
})
