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

const withDecomposition = (decomposition: unknown) => ({ ...data, drawdownDecomposition: decomposition } as unknown as SingleStockAnalysis)

test('the drawdown panel shows stock, sector and market side by side', () => {
  const html = render('advanced', { data: withDecomposition({
    symbol: 'SNDK', sectorEtf: 'SMH', sectorLabel: '半导体',
    stockDrawdownPct: -27.51, sectorDrawdownPct: -16.24, marketDrawdownPct: -2.58,
    excessVsSectorPct: -11.27, sectorExcessVsMarketPct: -13.66,
    classification: 'SECTOR_CYCLE', reason: '半导体整体比大盘多跌 13.66%，属板块级下跌',
  }) })
  assert.match(html, /回撤分解/)
  assert.match(html, /板块级下跌/)
  assert.match(html, /-27\.51%/, '个股回撤')
  assert.match(html, /-16\.24%/, '行业回撤')
  assert.match(html, /-2\.58%/, '大盘回撤')
  assert.match(html, /SMH/)
  assert.match(html, /未做 beta 调整/, '阈值为临时值这件事必须在界面上说明')
})

test('a company-specific drawdown is visually distinguished from a sector cycle', () => {
  const stock = render('advanced', { data: withDecomposition({
    symbol: 'TSLA', sectorEtf: 'XLY', sectorLabel: '可选消费',
    stockDrawdownPct: -25.79, sectorDrawdownPct: -9.72, marketDrawdownPct: -2.58,
    classification: 'STOCK_SPECIFIC', reason: '可选消费（XLY）未同步下跌，它却多跌 16.07%，属公司自身问题',
  }) })
  assert.match(stock, /drawdown-stock/)
  assert.match(stock, /公司自身问题/)
  assert.doesNotMatch(stock, /drawdown-sector/)
})

test('an unmapped symbol still reports its own drawdown without inventing a sector', () => {
  const html = render('advanced', { data: withDecomposition({
    symbol: 'ZZZZ', stockDrawdownPct: -40, marketDrawdownPct: -2.58,
    classification: 'UNMAPPED', reason: '未收录行业归属，不做行业对比',
  }) })
  assert.match(html, /未收录行业归属/)
  assert.match(html, /-40%/)
  assert.match(html, /行业<\/dt><dd>—/, '行业一栏必须显示为缺失，不得填入数字')
})

test('a response without the decomposition field renders the rest of the analysis', () => {
  const html = render('advanced', { data })
  assert.doesNotMatch(html, /回撤分解/)
  assert.match(html, /231\.59/, '缺少新字段不得导致整个分析不可用')
})

const withGrid = (grid: unknown) => ({
  ...data,
  drawdownDecomposition: { symbol: 'SNDK', classification: 'SECTOR_CYCLE', reason: '板块级下跌', stockDrawdownPct: -43 },
  drawdownGrid: grid,
} as unknown as SingleStockAnalysis)

const ELIGIBLE_GRID = {
  symbol: 'SNDK', status: 'ELIGIBLE', currentDrawdownPct: -43, deepestTriggeredPct: -40,
  totalAllocationCents: 800_000, maxPositionBps: 800,
  bands: [
    { drawdownPct: -30, amountCents: 200_000, cumulativeAmountCents: 200_000, cumulativePositionBps: 200, triggered: true },
    { drawdownPct: -40, amountCents: 200_000, cumulativeAmountCents: 400_000, cumulativePositionBps: 400, triggered: true },
    { drawdownPct: -50, amountCents: 200_000, cumulativeAmountCents: 600_000, cumulativePositionBps: 600, triggered: false },
    { drawdownPct: -60, amountCents: 200_000, cumulativeAmountCents: 800_000, cumulativePositionBps: 800, triggered: false },
  ],
  notes: ['触发条件只有跌幅，不含任何对底部的预测。', '纸面计划：只做记录与测算，不下单。'],
}

test('the grid shows every band, including the depths not yet reached', () => {
  const html = render('advanced', { data: withGrid(ELIGIBLE_GRID) })
  assert.match(html, /回撤网格/)
  assert.match(html, /已到 -40% 档/)
  for (const depth of ['-30%', '-40%', '-50%', '-60%']) assert.ok(html.includes(depth), `缺少 ${depth} 档`)
  assert.match(html, /band-triggered/)
  assert.match(html, /band-pending/, '未触发的深度也要显示，仓位上限才看得懂')
  assert.match(html, /\$8,000/, '总额度')
  assert.match(html, /不超过 8%/)
})

test('the grid always states that it forecasts nothing and places no orders', () => {
  const html = render('advanced', { data: withGrid(ELIGIBLE_GRID) })
  assert.match(html, /不含任何对底部的预测/)
  assert.match(html, /不下单/)
})

test('a blocked grid shows the gate reason and no amounts at all', () => {
  const html = render('advanced', { data: withGrid({
    symbol: 'XXXX', status: 'BLOCKED', bands: [], totalAllocationCents: 0, maxPositionBps: 800, notes: [],
    blockedReason: '行业未同步下跌，属公司自身问题。向下加仓可能是在接一把不会反弹的刀。',
  }) })
  assert.match(html, /不启动/)
  assert.match(html, /不会反弹的刀/)
  assert.doesNotMatch(html, /已触发/, '被拦截时不得出现任何档位金额')
})

test('an unchecked balance sheet blocks the grid and says so', () => {
  const html = render('advanced', { data: withGrid({
    symbol: 'XXXX', status: 'BLOCKED', bands: [], totalAllocationCents: 0, maxPositionBps: 800, notes: [],
    blockedReason: '未取到 SEC 财报，无法确认偿付能力。未检查不等于安全，因此不启动网格。',
  }) })
  assert.match(html, /未检查不等于安全/)
})

test('without saved portfolio inputs the grid asks for them instead of inventing amounts', () => {
  const html = render('advanced', { data: withGrid(undefined) })
  assert.match(html, /未配置/)
  assert.match(html, /尚未保存组合规模/)
  assert.doesNotMatch(html, /\$/, '没有组合规模就不得给出任何金额')
})
