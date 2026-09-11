import assert from 'node:assert/strict'
import test from 'node:test'

import type { AssetProfile } from '../../src/data/assetProfile.ts'
import { normalizeMarketSymbol } from '../../src/types.ts'
import { ASSET_PROFILE_REGISTRY } from './assetProfiles.ts'

const iwmProfile: AssetProfile = {
  symbol: normalizeMarketSymbol('IWM'),
  displayName: '罗素 2000 ETF',
  assetType: 'BROAD_MARKET_ETF',
  benchmarkSymbols: [normalizeMarketSymbol('SPY')],
  enabledSectors: ['price', 'volatility', 'breadth', 'rotation', 'crossAsset', 'sentiment'],
  ruleProfileId: 'broad-market-etf-v1',
}

test('core profile registry preserves the compatibility baseline', () => {
  assert.deepEqual(ASSET_PROFILE_REGISTRY.list().map((profile) => profile.symbol), ['SPY', 'QQQ', 'SMH'])
  assert.equal(ASSET_PROFILE_REGISTRY.get('spy')?.displayName, '标普 500 ETF')
  assert.equal(ASSET_PROFILE_REGISTRY.get('IWM'), undefined)
})

test('adding a profile returns a new registry without mutating the original', () => {
  const extended = ASSET_PROFILE_REGISTRY.withProfile(iwmProfile)

  assert.equal(ASSET_PROFILE_REGISTRY.get('IWM'), undefined)
  assert.deepEqual(extended.get('iwm'), iwmProfile)
  assert.deepEqual(extended.list().map((profile) => profile.symbol), ['SPY', 'QQQ', 'SMH', 'IWM'])
})

test('duplicate profile symbols are rejected instead of silently overwritten', () => {
  assert.throws(
    () => ASSET_PROFILE_REGISTRY.withProfile({ ...iwmProfile, symbol: normalizeMarketSymbol('SPY') }),
    /重复的市场代码/,
  )
})

test('invalid profile metadata is rejected at registration', () => {
  assert.throws(
    () => ASSET_PROFILE_REGISTRY.withProfile({ ...iwmProfile, displayName: '  ' }),
    /显示名称/,
  )
  assert.throws(
    () => ASSET_PROFILE_REGISTRY.withProfile({ ...iwmProfile, enabledSectors: [] }),
    /分析板块/,
  )
})
