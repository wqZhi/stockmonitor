import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createSingleStockAnalysisRequestFence,
  retainSameSymbolHistoricalAnalysis,
  shouldRequestSingleStockAnalysis,
} from './useSingleStockAnalysis.ts'
import type { SingleStockAnalysis } from '../api/singleStockAnalysis.ts'
import { normalizeMarketSymbol } from '../types.ts'

const aapl = { symbol: normalizeMarketSymbol('AAPL') } as SingleStockAnalysis

test('latest single-stock request wins and invalidation rejects a pending response', () => {
  const fence = createSingleStockAnalysisRequestFence()
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(second), false)
})

test('a failed refresh retains only same-symbol history and never leaks it across symbols', () => {
  assert.deepEqual(retainSameSymbolHistoricalAnalysis(aapl, normalizeMarketSymbol('AAPL')), {
    data: aapl, isHistorical: true,
  })
  assert.deepEqual(retainSameSymbolHistoricalAnalysis(aapl, normalizeMarketSymbol('MSFT')), {
    data: undefined, isHistorical: false,
  })
  assert.deepEqual(retainSameSymbolHistoricalAnalysis(undefined, normalizeMarketSymbol('AAPL')), {
    data: undefined, isHistorical: false,
  })
})

test('personalized mode never spends provider quota for a locked single-stock page', () => {
  assert.equal(shouldRequestSingleStockAnalysis(true, 'quick'), true)
  assert.equal(shouldRequestSingleStockAnalysis(true, 'advanced'), true)
  assert.equal(shouldRequestSingleStockAnalysis(true, 'personalized'), false)
  assert.equal(shouldRequestSingleStockAnalysis(false, 'advanced'), false)
})
