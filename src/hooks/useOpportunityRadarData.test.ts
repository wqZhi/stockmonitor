import assert from 'node:assert/strict'
import test from 'node:test'

import { createOpportunityRequestFence, mergeOpportunityRefreshState, newFeedbackRequestId } from './useOpportunityRadarData.ts'
import type { OpportunityStatusDto } from '../api/opportunity.ts'

test('only the newest Radar request may commit and disabling invalidates pending work', () => {
  const fence = createOpportunityRequestFence()
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(second), false)
})

test('feedback generates a fresh UUID idempotency key for each explicit action', () => {
  const first = newFeedbackRequestId()
  const second = newFeedbackRequestId()
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assert.notEqual(first, second)
})

test('status success plus list failure remains an explicit partial error instead of a trusted empty result', () => {
  const status = {
    mode: 'SHADOW', health: 'READY', generatedAt: '2026-08-20T18:00:00.000Z', activeCount: 0,
    scanScope: { source: 'SEC', forms: ['8-K', '6-K'], eventType: 'CLINICAL_TOPLINE' },
    sec: { lastAttemptAt: null, lastSuccessAt: null, lastFailureAt: null, error: null },
    market: { cadence: 'delayed-15m', marketDataAt: null }, latestSecPollAt: null, latestSecPollStatus: null,
    delayedCount: 0, missingMarketDataCount: 0,
    closedCount: 0,
    feedbackCounts: { useful: 0, noisy: 0, misleading: 0 },
    outcomeCounts: { pending: 0, resolved: 0 },
    capabilities: { clinicalCatalyst: true, delayedMarketData: true, trendOpportunity: false, marketFirst: false, ir: false, fda: false, news: false, notification: false },
  } satisfies OpportunityStatusDto
  const next = mergeOpportunityRefreshState(
    { items: [], closedItems: [], loading: true, historyLoading: true, stale: false, detailLoading: false, feedbackPending: false },
    { status: 'fulfilled', value: status },
    { status: 'rejected', reason: new Error('list unavailable') },
  )
  assert.equal(next.status, status)
  assert.equal(next.items.length, 0)
  assert.equal(next.stale, true)
  assert.match(next.error ?? '', /list unavailable/)
})

test('closed history failure is isolated and never replaces prior real history', () => {
  const previous = { items: [], closedItems: [{ id: 'closed-1' } as never], loading: true, historyLoading: true, stale: false, detailLoading: false, feedbackPending: false }
  const next = mergeOpportunityRefreshState(
    previous,
    { status: 'rejected', reason: new Error('status unavailable') },
    { status: 'rejected', reason: new Error('active unavailable') },
    { status: 'rejected', reason: new Error('history unavailable') },
  )
  assert.equal(next.closedItems, previous.closedItems)
  assert.equal(next.historyLoading, false)
  assert.equal(next.closedError, 'history unavailable')
})
