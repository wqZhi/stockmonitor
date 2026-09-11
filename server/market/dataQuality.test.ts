import assert from 'node:assert/strict'
import test from 'node:test'

import { assessDataPointQuality, summarizeAssetDataQuality } from './dataQuality.ts'

const NOW = new Date('2026-08-01T15:00:00.000Z')

function observation(overrides: Record<string, unknown> = {}) {
  return {
    key: 'core_quote',
    provider: 'alpaca' as const,
    timestamp: '2026-08-01T14:55:00.000Z',
    isAvailable: true,
    frequency: '5Min' as const,
    declaredDelaySeconds: 900,
    maxAgeSeconds: 1_800,
    isProxy: false,
    isCritical: true,
    ...overrides,
  }
}

test('classifies good, delayed, proxy, stale, missing, and conflicted data explicitly', () => {
  assert.equal(assessDataPointQuality(observation({ declaredDelaySeconds: 0 }), NOW).status, 'GOOD')
  const delayed = assessDataPointQuality(observation(), NOW)
  assert.equal(delayed.status, 'DELAYED')
  assert.equal(delayed.isDelayed, true)
  assert.equal(assessDataPointQuality(observation({ isProxy: true }), NOW).status, 'PROXY')
  assert.equal(assessDataPointQuality(observation({ timestamp: '2026-08-01T13:00:00.000Z', isProxy: true }), NOW).status, 'STALE')
  assert.equal(assessDataPointQuality(observation({ timestamp: undefined }), NOW).status, 'MISSING')
  assert.equal(assessDataPointQuality(observation({ isAvailable: false }), NOW).status, 'MISSING')
  assert.equal(assessDataPointQuality(observation({ isConflicted: true }), NOW).status, 'CONFLICTED')
})

test('critical stale or missing data blocks new confirmations', () => {
  const summary = summarizeAssetDataQuality([
    assessDataPointQuality(observation(), NOW),
    assessDataPointQuality(observation({ key: 'volatility', timestamp: undefined, isCritical: true }), NOW),
  ])

  assert.equal(summary.status, 'MISSING')
  assert.equal(summary.allowsNewConfirmation, false)
  assert.deepEqual(summary.blockingKeys, ['volatility'])
})

test('non-critical proxy data lowers quality without blocking confirmation', () => {
  const summary = summarizeAssetDataQuality([
    assessDataPointQuality(observation(), NOW),
    assessDataPointQuality(observation({ key: 'breadth', isProxy: true, isCritical: false }), NOW),
  ])

  assert.equal(summary.status, 'PROXY')
  assert.equal(summary.allowsNewConfirmation, true)
  assert.deepEqual(summary.proxyKeys, ['breadth'])
})
