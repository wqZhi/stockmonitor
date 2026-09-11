import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { SingleStockResearch } from '../api/singleStockResearch.ts'
import { SingleStockResearchPanel } from './SingleStockResearchPanel.tsx'

const research = {
  symbol: 'AAPL', researchStatus: 'RESEARCHING', ruleValidationStatus: 'UNVALIDATED', ruleVersion: 'single-stock-partial-v1', methodVersion: 'close-to-close-adjusted-v1',
  coverage: { observations: 21, matured5d: 20, matured20d: 1, pending5d: 1, pending20d: 20, firstAt: '2026-07-15T20:10:00.000Z', lastAt: '2026-08-14T20:10:00.000Z' },
  latestObservations: [{ id: 21, observedSessionDate: '2026-08-14', observedAt: '2026-08-14T20:10:00.000Z', marketDataAt: '2026-08-14T20:00:00.000Z', metrics: { stockClose: 231.59, spyClose: 644.22, return20dPct: 4.2, relativeVolume20d: 1.18, realizedVolatility20dPct: 24.8, spyReturn20dPct: 1.7, relativeStrength20dPct: 2.5 }, regime: { name: 'UPTREND', confidence: 'HIGH' }, outcomes: { '5d': { resolvedAt: '2026-08-21T20:10:00.000Z', resolvedSessionDate: '2026-08-21', stockReturnPct: 2.1, spyReturnPct: 0.8, excessReturnPct: 1.3 }, '20d': null } }],
  summaries: { horizons: [{ horizon: '5d', sampleCount: 20, displayStatus: 'DESCRIPTIVE', stats: { meanStockReturnPct: 1.3, medianStockReturnPct: 1.1, positiveReturnRatePct: 60, meanSpyReturnPct: 0.6, meanExcessReturnPct: 0.7 } }, { horizon: '20d', sampleCount: 1, displayStatus: 'RESEARCHING' }], regimes: [{ regime: 'UPTREND', horizon: '5d', sampleCount: 12, displayStatus: 'RESEARCHING' }], sensitivity: [{ cohort: 'RS_GE_5', label: '相对强弱 ≥ 5%', horizon: '5d', sampleCount: 4, displayStatus: 'RESEARCHING' }] },
} as unknown as SingleStockResearch

function render(mode: 'quick' | 'advanced', overrides: Partial<Parameters<typeof SingleStockResearchPanel>[0]> = {}) {
  return renderToStaticMarkup(createElement(SingleStockResearchPanel, {
    symbol: 'AAPL', mode, data: research, loading: false, isHistorical: false,
    onRefresh: async () => undefined, ...overrides,
  }))
}

test('quick mode shows only honest research progress', () => {
  const html = render('quick')
  assert.match(html, /前向验证进度/)
  assert.match(html, /观察样本.*?<strong>21<\/strong>/s)
  assert.match(html, /5 日成熟.*?<strong>20<\/strong>/s)
  assert.match(html, /20 日成熟.*?<strong>1<\/strong>/s)
  assert.match(html, /研究中/)
  assert.doesNotMatch(html, /正收益比例|平均超额|敏感性分组|Regime 分层/)
})

test('advanced mode shows observation lifecycle, SPY/excess, regime and preregistered sensitivity', () => {
  const html = render('advanced')
  assert.match(html, /观察 → 5 日 → 20 日/)
  assert.match(html, /股票收益/)
  assert.match(html, /SPY 收益/)
  assert.match(html, /超额收益/)
  assert.match(html, /Regime 分层/)
  assert.match(html, /上涨趋势/)
  assert.match(html, /参数敏感性/)
  assert.match(html, /相对强弱 ≥ 5%/)
  assert.match(html, /样本少于 20/)
  assert.match(html, /仅为描述性统计，不代表因果关系或买卖结论/)
  assert.doesNotMatch(html, /最优参数|建议买入|胜率/)
})

test('zero-sample response still renders ready and researching state', () => {
  const empty: SingleStockResearch = {
    ...research,
    coverage: { observations: 0, matured5d: 0, matured20d: 0, pending5d: 0, pending20d: 0, firstAt: null, lastAt: null },
    latestObservations: [], summaries: { horizons: [], regimes: [], sensitivity: [] },
  }
  const html = render('advanced', { data: empty })
  assert.match(html, /研究采集已就绪/)
  assert.match(html, /尚无观察样本/)
  assert.match(html, /研究中/)
})

test('same-symbol failure retains stale research and exposes an accessible retry', () => {
  const html = render('advanced', { error: '服务暂不可用', isHistorical: true })
  assert.match(html, /role="alert"/)
  assert.match(html, /继续显示历史研究/)
  assert.match(html, /重新读取研究/)
})
