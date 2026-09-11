import assert from 'node:assert/strict'
import test from 'node:test'

import { buildResearchRuleSnapshot, hashResearchSnapshot } from './research-rules.ts'

test('rule snapshot freezes the preregistered thresholds and close-to-close method without direction or slippage', () => {
  const snapshot = buildResearchRuleSnapshot()
  assert.deepEqual(snapshot.sensitivityThresholds, {
    relativeStrength20dPct: [0, 5],
    relativeVolume20d: [1, 1.2],
  })
  assert.equal(snapshot.outcomeMethodVersion, 'close-to-close-adjusted-v1')
  assert.equal('direction' in snapshot, false)
  assert.equal('slippage' in snapshot, false)
  assert.equal(Object.isFrozen(snapshot), true)
})

test('snapshot hash is stable across object key order and changes with inputs', () => {
  const left = hashResearchSnapshot({ b: 2, a: { y: 2, x: 1 } })
  const right = hashResearchSnapshot({ a: { x: 1, y: 2 }, b: 2 })
  assert.equal(left, right)
  assert.match(left, /^[a-f0-9]{64}$/)
  assert.notEqual(left, hashResearchSnapshot({ a: { x: 1, y: 3 }, b: 2 }))
})

