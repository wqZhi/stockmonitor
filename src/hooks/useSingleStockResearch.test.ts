import assert from 'node:assert/strict'
import test from 'node:test'

import type { SingleStockResearch } from '../api/singleStockResearch.ts'
import { normalizeMarketSymbol } from '../types.ts'
import {
  createSingleStockResearchRequestFence,
  retainSameSymbolHistoricalResearch,
  shouldRequestSingleStockResearch,
} from './useSingleStockResearch.ts'

const aapl = { symbol: normalizeMarketSymbol('AAPL') } as SingleStockResearch

test('latest research request wins and invalidation rejects a pending response', () => {
  const fence = createSingleStockResearchRequestFence()
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(second), false)
})

test('failed refresh retains only same-symbol research as stale', () => {
  assert.deepEqual(retainSameSymbolHistoricalResearch(aapl, normalizeMarketSymbol('AAPL')), { data: aapl, isHistorical: true })
  assert.deepEqual(retainSameSymbolHistoricalResearch(aapl, normalizeMarketSymbol('MSFT')), { data: undefined, isHistorical: false })
})

test('research is requested only for single stocks outside personalized mode', () => {
  assert.equal(shouldRequestSingleStockResearch(true, 'quick'), true)
  assert.equal(shouldRequestSingleStockResearch(true, 'advanced'), true)
  assert.equal(shouldRequestSingleStockResearch(true, 'personalized'), false)
  assert.equal(shouldRequestSingleStockResearch(false, 'advanced'), false)
  assert.equal(shouldRequestSingleStockResearch(true, 'advanced', false), false)
})
