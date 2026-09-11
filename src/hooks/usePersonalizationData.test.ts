import assert from 'node:assert/strict'
import test from 'node:test'

import { createPersonalizationRequestFence, createSubmissionLock } from './usePersonalizationData.ts'

test('latest personalization request wins and invalidation rejects pending results', () => {
  const fence = createPersonalizationRequestFence()
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.invalidate()
  assert.equal(fence.isCurrent(second), false)
})

test('submission lock rejects a double click until the active request settles', () => {
  const lock = createSubmissionLock()
  const first = lock.acquire()
  assert.equal(typeof first, 'number')
  assert.equal(lock.acquire(), undefined)
  lock.release(first!)
  assert.equal(typeof lock.acquire(), 'number')
  lock.reset()
  assert.equal(typeof lock.acquire(), 'number')
})

test('a settled request cannot unlock a newer submission after a symbol reset', () => {
  const lock = createSubmissionLock()
  const staleToken = lock.acquire()!
  lock.reset()
  const currentToken = lock.acquire()!
  lock.release(staleToken)
  assert.equal(lock.acquire(), undefined)
  lock.release(currentToken)
  assert.equal(typeof lock.acquire(), 'number')
})
