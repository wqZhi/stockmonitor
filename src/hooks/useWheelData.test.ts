import assert from 'node:assert/strict'
import test from 'node:test'

import { createWheelObservationSubmissionLock, createWheelRequestFence, normalizeWheelView } from './useWheelData.ts'

test('only the newest Wheel workspace request may commit state', () => {
  const fence = createWheelRequestFence()
  const first = fence.begin()
  const second = fence.begin()

  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(second), false)
})

test('normalizes missing workspace data to usable empty Paper Mode state', () => {
  assert.deepEqual(normalizeWheelView(undefined), { cycles: [], legs: [], settings: undefined })
})

test('observation submission lock fences double clicks per leg and releases after settlement', () => {
  const lock = createWheelObservationSubmissionLock()

  assert.equal(lock.tryBegin('leg-1'), true)
  assert.equal(lock.tryBegin('leg-1'), false)
  assert.equal(lock.tryBegin('leg-2'), true)
  lock.finish('leg-1')
  assert.equal(lock.tryBegin('leg-1'), true)
  lock.finish('leg-1')
  lock.finish('leg-2')
})
