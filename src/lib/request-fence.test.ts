import assert from 'node:assert/strict'
import test from 'node:test'

import { createRequestFence } from './request-fence.ts'

test('后发起的请求胜出，先发起的迟到响应被丢弃', () => {
  const fence = createRequestFence()
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false, '迟到的旧响应会把新数据覆盖成过期数据')
  assert.equal(fence.isCurrent(second), true)
})

test('invalidate 之后连当前请求也不再采用', () => {
  const fence = createRequestFence()
  const current = fence.begin()
  fence.invalidate()
  assert.equal(fence.isCurrent(current), false)
})
