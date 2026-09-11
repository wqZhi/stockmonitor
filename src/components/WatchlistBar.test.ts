import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { WatchlistBar } from './WatchlistBar.tsx'
import type { WatchlistItem } from '../api/watchlist.ts'
import { normalizeMarketSymbol } from '../types.ts'

const items = [
  { symbol: 'SPY', displayName: 'SPY', isCoreAsset: true, isPinned: true, sortOrder: 0, assetType: 'BROAD_MARKET_ETF' },
  { symbol: 'QQQ', displayName: 'QQQ', isCoreAsset: true, isPinned: true, sortOrder: 1, assetType: 'INDEX_THEME_ETF' },
  { symbol: 'SMH', displayName: 'SMH', isCoreAsset: true, isPinned: true, sortOrder: 2, assetType: 'SECTOR_ETF' },
  { symbol: 'IWM', displayName: 'Russell 2000 ETF', isCoreAsset: false, isPinned: false, sortOrder: 3, assetType: 'BROAD_MARKET_ETF', assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', validatedSampleCount: 0, proxiedSectors: [], reasons: [], assessedAt: '' } },
  { symbol: 'AAPL', displayName: 'Apple Inc.', isCoreAsset: false, isPinned: false, sortOrder: 4, assetType: 'SINGLE_STOCK', assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', validatedSampleCount: 0, proxiedSectors: [], reasons: [], assessedAt: '' } },
] as unknown as readonly WatchlistItem[]

test('watchlist bar exposes labelled pressed buttons and a manager control', () => {
  const html = renderToStaticMarkup(createElement(WatchlistBar, {
    items,
    selectedSymbol: normalizeMarketSymbol('IWM'),
    loading: false,
    onSelect: () => undefined,
    onOpenManager: () => undefined,
  }))
  assert.match(html, /aria-label="股票与 ETF 自选列表"/)
  assert.match(html, /aria-pressed="true"/)
  assert.match(html, />IWM</)
  assert.match(html, /管理自选/)
  assert.match(html, /部分覆盖/)
  assert.match(html, /股票与 ETF 自选/)
  assert.match(html, />AAPL</)
})
