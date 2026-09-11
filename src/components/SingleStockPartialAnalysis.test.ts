import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { SingleStockPartialAnalysis } from './SingleStockPartialAnalysis.tsx'
import type { SingleStockAnalysis } from '../api/singleStockAnalysis.ts'
import type { WatchlistItem } from '../api/watchlist.ts'

const item = {
  symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK', isCoreAsset: false, isPinned: false, sortOrder: 3,
  assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', reasons: [], assessedAt: '' },
} as unknown as WatchlistItem

const data = {
  symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK', capabilityCoverage: 'PARTIAL',
  ruleValidationStatus: 'UNVALIDATED', templateVersion: 'single-stock-partial-v1',
  marketDataAt: '2026-08-14T20:00:00.000Z', provider: { id: 'alpaca', label: 'Alpaca 完整 SIP', cadence: 'daily' },
  freshness: { status: 'FRESH', asOf: '2026-08-14T20:00:00.000Z' },
  profile: { primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers', source: 'massive', verifiedAt: '2026-08-15T12:00:00.000Z' },
  observation: { latestClose: 231.59, dailyChangePct: 0.42, return20dPct: 4.2, relativeVolume20d: 1.18,
    realizedVolatility20dPct: 24.8, spyReturn20dPct: 1.7, relativeStrength20dPct: 2.5, alignedSessions: 21 },
  missingCapabilities: ['SECTOR_BENCHMARK', 'FUNDAMENTALS_AND_VALUATION', 'EARNINGS_EXPECTATIONS', 'COMPANY_NEWS_AND_EVENTS'],
} as unknown as SingleStockAnalysis

function render(mode: 'quick' | 'advanced' | 'personalized', overrides: Partial<Parameters<typeof SingleStockPartialAnalysis>[0]> = {}) {
  return renderToStaticMarkup(createElement(SingleStockPartialAnalysis, {
    item, mode, data, loading: false, isHistorical: false, onRefresh: async () => undefined, ...overrides,
  }))
}

test('quick mode shows a compact PARTIAL observation with provenance and explicit limits', () => {
  const html = render('quick')
  assert.match(html, /单股部分观察/)
  assert.match(html, /部分覆盖/)
  assert.match(html, /规则未验证/)
  assert.match(html, /231\.59/)
  assert.match(html, /20 日收益/)
  assert.match(html, /Alpaca 完整 SIP/)
  assert.match(html, /数据时点/)
  assert.match(html, /公司基本面/)
  assert.match(html, /财报预期/)
  assert.match(html, /行业基准/)
  assert.match(html, /公司事件/)
  assert.match(html, /不会生成完整买卖结论或个性化金额/)
  assert.doesNotMatch(html, /买方证据|卖方证据|确认条件/)
})

test('advanced mode expands price, volume, volatility and relative-SPY observations', () => {
  const html = render('advanced')
  assert.match(html, /最新收盘/)
  assert.match(html, /日涨跌/)
  assert.match(html, /相对成交量/)
  assert.match(html, /年化实现波动率/)
  assert.match(html, /SPY 20 日收益/)
  assert.match(html, /相对 SPY 强弱/)
  assert.match(html, /1\.18×/)
  assert.match(html, /24\.80%/)
  assert.match(html, /公司参考信息/)
  assert.match(html, /XNAS/)
  assert.match(html, /3571/)
  assert.match(html, /Electronic Computers/)
  assert.match(html, /行业分类参考，不是基本面或估值/)
})

test('personalized mode is explicitly disabled and renders no amount form', () => {
  const html = render('personalized')
  assert.match(html, /个性化决策暂不适用于单股/)
  assert.match(html, /仅提供观察/)
  assert.doesNotMatch(html, /标准投入金额|组合总市值|保存并生成纸面建议|<form/)
  assert.doesNotMatch(html, /前向验证进度|Regime 分层|参数敏感性/)
})

test('same-symbol failed refresh labels retained output historical while quote-only is honest', () => {
  const historical = render('advanced', { error: '服务暂不可用', isHistorical: true })
  assert.match(historical, /历史观察/)
  assert.match(historical, /服务暂不可用/)

  const quoteOnly = render('quick', { data: {
    ...data, capabilityCoverage: 'QUOTE_ONLY', quote: { latestClose: 231.59, dailyChangePct: 0.42 },
    reason: '有效交易日不足 21 个', observation: undefined,
  } as unknown as SingleStockAnalysis })
  assert.match(quoteOnly, /仅行情/)
  assert.match(quoteOnly, /有效交易日不足 21 个/)
  assert.doesNotMatch(quoteOnly, /0\.00%/)
})
