import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { DynamicEtfSummary } from './DynamicEtfSummary.tsx'
import type { WatchlistItem } from '../api/watchlist.ts'

test('dynamic ETF summary states quote cadence, coverage and rule limits in text', () => {
  const item = {
    symbol: 'IWM', displayName: 'Russell 2000 ETF', assetType: 'BROAD_MARKET_ETF', isCoreAsset: false, isPinned: false, sortOrder: 3,
    quote: { price: 231.5, changePct: -0.25, marketDataAt: '2026-08-14T19:55:00Z', cadence: 'delayed-15m', stale: true },
    assessment: { capabilityCoverage: 'QUOTE_ONLY', ruleValidationStatus: 'UNVALIDATED', validatedSampleCount: 0, proxiedSectors: [], reasons: ['尚无六板块模板'], assessedAt: '' },
  } as unknown as WatchlistItem
  const html = renderToStaticMarkup(createElement(DynamicEtfSummary, { item }))
  assert.match(html, /IWM/)
  assert.match(html, /仅行情/)
  assert.match(html, /规则未验证/)
  assert.match(html, /延迟 15 分钟/)
  assert.match(html, /行情已过期/)
  assert.match(html, /不会生成完整买卖结论/)
  assert.doesNotMatch(html, /六项独立证据/)
})

test('single-stock summary shows partial analysis boundaries without complete trading conclusions', () => {
  const item = {
    symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK', isCoreAsset: false, isPinned: false, sortOrder: 3,
    quote: { price: 231.5, changePct: 0.42, marketDataAt: '2026-08-14T19:55:00Z', cadence: 'delayed-15m', stale: false },
    assessment: {
      capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', validatedSampleCount: 0, proxiedSectors: [],
      reasons: ['单股第一阶段仅覆盖价格、成交量、相对强弱和市场背景，不输出完整个股买卖结论。'],
      assessedAt: '',
    },
  } as unknown as WatchlistItem
  const html = renderToStaticMarkup(createElement(DynamicEtfSummary, { item }))
  assert.match(html, /自选股票 · 部分分析/)
  assert.match(html, /部分分析/)
  assert.match(html, /个股自身/)
  assert.match(html, /行业层/)
  assert.match(html, /市场层/)
  assert.match(html, /不输出完整个股买卖结论/)
  assert.doesNotMatch(html, /六项独立证据/)
})
