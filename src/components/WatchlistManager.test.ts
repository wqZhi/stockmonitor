import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { isValidationCurrent, WatchlistManager } from './WatchlistManager.tsx'
import type { WatchlistItem, SymbolValidationResult } from '../api/watchlist.ts'

const items = [
  { symbol: 'SPY', displayName: 'SPY', isCoreAsset: true, isPinned: true, sortOrder: 0 },
  { symbol: 'IWM', displayName: 'IWM', isCoreAsset: false, isPinned: false, sortOrder: 3 },
] as unknown as readonly WatchlistItem[]

test('manager labels validation input, status, core protection and user actions', () => {
  const validation = { valid: true, profile: { symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK', exchange: 'XNAS', currency: 'USD' }, assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', validatedSampleCount: 0, proxiedSectors: [], reasons: ['尚未完成单股规则验证'], assessedAt: '' }, cacheExpiresAt: '' } as unknown as SymbolValidationResult
  const html = renderToStaticMarkup(createElement(WatchlistManager, {
    open: true,
    items,
    validation,
    validationLoading: false,
    mutationLoading: false,
    onClose: () => undefined,
    onValidate: async () => undefined,
    onAdd: async () => undefined,
    onDelete: async () => undefined,
    onMove: async () => undefined,
  }))

  assert.match(html, /role="dialog"/)
  assert.match(html, /aria-modal="true"/)
  assert.match(html, /<label[^>]*for="watchlist-symbol"/)
  assert.match(html, /role="status"/)
  assert.match(html, /股票或 ETF/)
  assert.match(html, /Apple Inc\. · 已确认股票/)
  assert.match(html, /尚未完成单股规则验证/)
  assert.match(html, /核心标的，固定保留/)
  assert.match(html, /aria-label="删除 IWM"/)
  assert.doesNotMatch(html, /aria-label="删除 SPY"/)
  assert.match(html, /aria-label="上移 IWM"/)
})

test('a validation result is usable only while the input still names that symbol', () => {
  assert.equal(isValidationCurrent(' iwm ', 'IWM'), true)
  assert.equal(isValidationCurrent('XLK', 'IWM'), false)
})
