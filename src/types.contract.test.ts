import assert from 'node:assert/strict'
import test from 'node:test'

import { isCoreAssetId, normalizeMarketSymbol, type CoreAssetId, type MarketSymbol } from './types'

const coreAsset: CoreAssetId = 'SPY'
const watchlistSymbol: MarketSymbol = normalizeMarketSymbol('IWM')

// @ts-expect-error MarketSymbol values must be created through normalizeMarketSymbol.
const unnormalizedSymbol: MarketSymbol = 'IWM'

// @ts-expect-error Non-core symbols must not enter the legacy dashboard flow.
const nonCoreAsset: CoreAssetId = 'IWM'

void coreAsset
void watchlistSymbol
void unnormalizedSymbol
void nonCoreAsset

test('recognizes only the three compatibility core assets', () => {
  assert.equal(isCoreAssetId('SPY'), true)
  assert.equal(isCoreAssetId('QQQ'), true)
  assert.equal(isCoreAssetId('SMH'), true)
  assert.equal(isCoreAssetId('IWM'), false)
})

test('normalizes market symbols at the system boundary', () => {
  assert.equal(normalizeMarketSymbol(' brk.b '), 'BRK.B')
  assert.equal(normalizeMarketSymbol('smh'), 'SMH')
  assert.throws(() => normalizeMarketSymbol(''), /格式无效/)
  assert.throws(() => normalizeMarketSymbol('BAD SYMBOL'), /格式无效/)
})
