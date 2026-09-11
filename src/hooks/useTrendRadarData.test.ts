import assert from 'node:assert/strict'
import test from 'node:test'

import type { TrendListDto, TrendStatusDto } from '../api/trend.ts'
import { createTrendRequestFence, mergeTrendRefreshState } from './useTrendRadarData.ts'

const STATUS: TrendStatusDto = {
  mode: 'SHADOW', health: 'EMPTY', enabled: true, generatedAt: '2026-08-21T20:20:00.000Z',
  lastSuccessfulSession: '2026-08-21', activeCount: 0, closedCount: 0,
  universe: { symbols: 20, benchmarks: ['SPY', 'SMH'] }, researchBoundary: 'price-only',
}

test('trend request fence rejects stale responses', () => {
  const fence = createTrendRequestFence()
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(second), false)
})

test('partial trend refresh preserves previous real records and marks stale', () => {
  const previous = {
    items: [{ id: 'trend-old' } as never], closedItems: [], loading: true, historyLoading: true,
    stale: false, detailLoading: false,
  }
  const next = mergeTrendRefreshState(
    previous,
    { status: 'fulfilled', value: STATUS },
    { status: 'rejected', reason: new Error('trend list unavailable') },
    { status: 'fulfilled', value: { items: [], nextCursor: null } satisfies TrendListDto },
  )
  assert.equal(next.status, STATUS)
  assert.equal(next.items, previous.items)
  assert.equal(next.stale, true)
  assert.match(next.error ?? '', /trend list unavailable/)
})
