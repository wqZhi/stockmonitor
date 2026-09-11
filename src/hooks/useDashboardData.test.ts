import assert from 'node:assert/strict'
import test from 'node:test'

import { createLatestRequestFence } from './useDashboardData.ts'

test('only the newest overlapping dashboard refresh may commit state', () => {
  const fence = createLatestRequestFence()
  const olderRequest = fence.begin()
  const newerRequest = fence.begin()

  assert.equal(fence.isCurrent(olderRequest), false)
  assert.equal(fence.isCurrent(newerRequest), true)

  fence.invalidate()
  assert.equal(fence.isCurrent(newerRequest), false)
})
