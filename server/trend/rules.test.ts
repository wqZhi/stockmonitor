import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PRICE_TREND_MANIFEST,
  PRICE_TREND_MANIFEST_HASH,
  PRICE_TREND_RULES,
  PRICE_TREND_RULES_HASH,
  stableHash,
} from './rules.ts'

test('PRICE_TREND manifest is versioned, immutable, and contains exactly twenty candidates plus two benchmarks', () => {
  assert.equal(PRICE_TREND_MANIFEST.version, 'price-trend-universe-v1')
  assert.equal(PRICE_TREND_MANIFEST.candidates.length, 20)
  assert.equal(new Set(PRICE_TREND_MANIFEST.candidates).size, 20)
  assert.deepEqual(PRICE_TREND_MANIFEST.benchmarks, ['SPY', 'SMH'])
  assert.equal(PRICE_TREND_MANIFEST.candidates.includes('SPY'), false)
  assert.equal(PRICE_TREND_MANIFEST.candidates.includes('SMH'), false)
  assert.ok(Object.isFrozen(PRICE_TREND_MANIFEST))
  assert.ok(Object.isFrozen(PRICE_TREND_MANIFEST.candidates))
  assert.match(PRICE_TREND_MANIFEST_HASH, /^[a-f0-9]{64}$/)
})

test('PRICE_TREND rules expose stable, deterministic evidence thresholds', () => {
  assert.equal(PRICE_TREND_RULES.minimumAlignedSessions, 65)
  assert.equal(PRICE_TREND_RULES.confirmationSessions, 3)
  assert.deepEqual(PRICE_TREND_RULES.dimensions, ['STRUCTURE', 'RELATIVE_STRENGTH', 'VOLUME', 'BREADTH'])
  assert.ok(Object.isFrozen(PRICE_TREND_RULES))
  assert.match(PRICE_TREND_RULES_HASH, /^[a-f0-9]{64}$/)
  assert.equal(stableHash({ b: 2, a: 1 }), stableHash({ a: 1, b: 2 }))
})
