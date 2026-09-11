import assert from 'node:assert/strict'
import test from 'node:test'

import { createWatchlistRequestFence, moveWatchlistSymbol } from './useWatchlistData.ts'
import type { WatchlistItem } from '../api/watchlist.ts'

const core = ['SPY', 'QQQ', 'SMH'].map((symbol, sortOrder) => ({ symbol, sortOrder, isCoreAsset: true })) as unknown as readonly WatchlistItem[]
const dynamic = ['IWM', 'XLK'].map((symbol, index) => ({ symbol, sortOrder: index + 3, isCoreAsset: false })) as unknown as readonly WatchlistItem[]

test('latest request fence prevents stale watchlist responses from committing', () => {
  const fence = createWatchlistRequestFence()
  const oldRequest = fence.begin()
  const newRequest = fence.begin()
  assert.equal(fence.isCurrent(oldRequest), false)
  assert.equal(fence.isCurrent(newRequest), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(newRequest), false)
})

test('a separate request fence also rejects an older mutation refresh', () => {
  const mutationFence = createWatchlistRequestFence()
  const firstMutation = mutationFence.begin()
  const secondMutation = mutationFence.begin()
  assert.equal(mutationFence.isCurrent(firstMutation), false)
  assert.equal(mutationFence.isCurrent(secondMutation), true)
})

test('moving a user ETF is immutable and cannot move through the pinned core boundary', () => {
  const original = [...core, ...dynamic]
  const moved = moveWatchlistSymbol(original, 'XLK', 'up')
  assert.deepEqual(moved.map((item) => item.symbol), ['SPY', 'QQQ', 'SMH', 'XLK', 'IWM'])
  assert.deepEqual(original.map((item) => item.symbol), ['SPY', 'QQQ', 'SMH', 'IWM', 'XLK'])
  assert.equal(moveWatchlistSymbol(original, 'IWM', 'up'), original)
  assert.equal(moveWatchlistSymbol(original, 'SPY', 'down'), original)
})
