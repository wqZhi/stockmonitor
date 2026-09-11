import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  OpportunityRadarWorkspace,
  type OpportunityRadarWorkspaceProps,
} from './OpportunityRadarWorkspace.tsx'
import type { OpportunityDetailDto, OpportunityListItemDto, OpportunityStatusDto } from '../../api/opportunity.ts'
import type { TrendDetailDto, TrendListItemDto, TrendStatusDto } from '../../api/trend.ts'

const status: OpportunityStatusDto = {
  mode: 'SHADOW',
  health: 'READY',
  generatedAt: '2026-08-20T18:00:00.000Z',
  activeCount: 1,
  scanScope: { source: 'SEC', forms: ['8-K', '6-K'], eventType: 'CLINICAL_TOPLINE' },
  sec: { lastAttemptAt: '2026-08-20T17:59:00.000Z', lastSuccessAt: '2026-08-20T17:59:00.000Z', lastFailureAt: null, error: null },
  market: { cadence: 'delayed-15m', marketDataAt: '2026-08-20T17:45:00.000Z' },
  latestSecPollAt: '2026-08-20T17:59:00.000Z', latestSecPollStatus: 'COMPLETED', delayedCount: 1, missingMarketDataCount: 0,
  closedCount: 1,
  capabilities: { clinicalCatalyst: true, delayedMarketData: true, trendOpportunity: false, marketFirst: false, ir: false, fda: false, news: false, notification: false },
  feedbackCounts: { useful: 2, noisy: 1, misleading: 0 },
  outcomeCounts: { pending: 3, resolved: 4 },
}

const opportunity: OpportunityListItemDto = {
  id: 'opportunity-1', ticker: 'TGTX', issuer: 'TG Therapeutics', lifecycle: 'ACTIVE',
  opportunityType: 'CLINICAL_CATALYST', entryState: 'EARLY',
  acceptedAt: '2026-05-27T00:00:00.000Z', observedAt: '2026-05-27T00:01:00.000Z',
  phase: 'PHASE_3', resultType: 'TOPLINE', primaryEndpoint: 'MET', safety: 'NO_EXPLICIT_NEW_SIGNAL',
  direction: 'POSITIVE', materiality: 'HIGH', ruleVersion: 'clinical-topline-v1',
  referencePrice: 39.74, referencePriceAt: '2026-05-26T19:55:00.000Z', currentPrice: 40.08,
  marketDataAt: '2026-05-27T14:45:00.000Z', candidateReturnPct: .86, spyReturnPct: .05,
  spyAdjustedReturnPct: .81, marketState: 'DELAYED', extensionState: 'UNKNOWN', freshness: 'DELAYED',
  uncertainty: 'SEC accepted time is day-level in this calibration sample.',
  updatedAt: '2026-05-27T14:45:00.000Z', expiresAt: '2026-06-01T00:00:00.000Z',
}

const trendStatus: TrendStatusDto = {
  mode: 'SHADOW', health: 'READY', enabled: true, generatedAt: '2026-08-21T00:20:00Z',
  lastSuccessfulSession: '2026-08-20', activeCount: 1, closedCount: 0,
  universe: { symbols: 20, benchmarks: ['SPY', 'SMH'] },
  researchBoundary: '仅基于价格、成交量和相对强度。',
}

const trend: TrendListItemDto = {
  id: 'trend-1', ticker: 'MU', issuer: 'Micron Technology', lifecycle: 'ACTIVE',
  opportunityType: 'PRICE_TREND', phase: 'CONFIRMED', evidence: [
    { grade: 'A', dimension: 'STRUCTURE', passed: true, explanation: '收盘价与均线结构', metrics: {} },
    { grade: 'B', dimension: 'RELATIVE_STRENGTH', passed: true, explanation: '相对 SPY 与 SMH', metrics: {} },
    { grade: 'C', dimension: 'VOLUME', passed: false, explanation: '成交量持续性', metrics: {} },
    { grade: 'D', dimension: 'BREADTH', passed: true, explanation: '同业广度', metrics: {} },
  ],
  asOfSession: '2026-08-20', updatedAt: '2026-08-21T00:15:00Z', ruleVersion: 'price-trend-v1',
  spyRelativeStrengthPct: 7.4, smhRelativeStrengthPct: 3.1, volumeRatio: 1.22, peerBreadthPct: 68,
  coverage: { observedSessions: 200, requiredSessions: 200, observedPeers: 17, requiredPeers: 20 },
  freshness: 'CURRENT', uncertainty: '仅基于收盘后价格与成交量。',
}

const baseProps: OpportunityRadarWorkspaceProps = {
  status,
  items: [opportunity],
  closedItems: [{ ...opportunity, id: 'closed-1', lifecycle: 'CLOSED' }],
  loading: false,
  watchlistSymbols: [] as readonly string[],
  onRefresh: () => undefined,
  onOpenDetail: () => undefined,
  onOpenTrendDetail: () => undefined,
  onCloseDetail: () => undefined,
  onAddToWatchlist: async () => undefined,
  onOpenFullAnalysis: async () => undefined,
  onFeedback: async () => undefined,
}

function renderRadar(overrides: Partial<OpportunityRadarWorkspaceProps> = {}): string {
  return renderToStaticMarkup(createElement(OpportunityRadarWorkspace, { ...baseProps, ...overrides }))
}

test('renders the permanent Shadow boundary and delayed ACTIVE opportunity without trading claims', () => {
  const html = renderRadar()
  assert.match(html, /Shadow Mode/)
  assert.match(html, /SEC 8-K\/6-K/)
  assert.match(html, /约延迟 15 分钟/)
  assert.match(html, /TGTX/)
  assert.match(html, /Phase 3/)
  assert.match(html, /主终点已达到/)
  assert.match(html, /行情延迟/)
  assert.match(html, /最大不确定性/)
  assert.match(html, /Direction/)
  assert.match(html, /机会强度/)
  assert.match(html, /Market Confirmation/)
  assert.match(html, /延迟数据，无法确认/)
  assert.match(html, /Entry State/)
  assert.match(html, /快速查看/)
  assert.match(html, /全面分析/)
  assert.match(html, /历史机会/)
  assert.doesNotMatch(html, /实时|买入|推荐|快速布局|强烈看涨/)
})

test('enables the trend filter only when the independent Trend engine is enabled', () => {
  const html = renderRadar({ trendEnabled: true, trendStatus, trendItems: [trend] })
  assert.match(html, />全部</)
  assert.match(html, />突发催化</)
  assert.match(html, /aria-pressed="false">趋势机会</)
  assert.match(html, />我的自选</)

  const disabled = renderRadar()
  assert.match(disabled, /趋势机会[^<]*未接入/)
})

test('renders real price trend records with evidence, coverage and permanent market-only boundary', () => {
  const html = renderRadar({ trendEnabled: true, trendStatus, trendItems: [trend] })
  assert.match(html, /MU/)
  assert.match(html, /价格趋势 · Market-only Shadow/)
  assert.match(html, /A 通过/)
  assert.match(html, /B 通过/)
  assert.match(html, /C 未通过/)
  assert.match(html, /D 通过/)
  assert.match(html, /相对 SPY/)
  assert.match(html, /\+7\.40%/)
  assert.match(html, /相对 SMH/)
  assert.match(html, /\+3\.10%/)
  assert.match(html, /成交量比率/)
  assert.match(html, /1\.22×/)
  assert.match(html, /同业广度/)
  assert.match(html, /68\.00%/)
  assert.match(html, /截至交易日/)
  assert.match(html, /2026-08-20/)
  assert.match(html, /覆盖 200\/200 个交易日 · 17\/20 个同业/)
  assert.match(html, /仅基于收盘后价格与成交量/)
  assert.doesNotMatch(html, /买点|推荐|全市场/)
})

test('renders a discriminated Trend detail without SEC or clinical claims', () => {
  const detail: TrendDetailDto = {
    ...trend,
    researchBoundary: '仅供价格趋势 Shadow 研究复核，不是投资建议。',
    evidence: [
      { grade: 'A', dimension: 'STRUCTURE', passed: true, explanation: '长期结构：收盘价高于 200 日均线', metrics: {} },
      { grade: 'D', dimension: 'BREADTH', passed: true, explanation: '同业确认：68.00%', metrics: {} },
    ],
    qualificationReasons: ['相对 SPY 强度满足固定规则'],
    timeline: [{ phase: 'FORMING', asOfSession: '2026-08-18', recordedAt: '2026-08-19T00:10:00Z', reason: '进入形成阶段' }],
    expiryCondition: '固定规则失效后转入 FADED。',
  }
  const html = renderRadar({ items: [], trendEnabled: true, trendStatus, trendItems: [trend], trendDetail: detail })
  assert.match(html, /价格趋势 Shadow 详情/)
  assert.match(html, /A · 结构/)
  assert.match(html, /长期结构/)
  assert.match(html, /收盘价高于 200 日均线/)
  assert.match(html, /进入形成阶段/)
  assert.doesNotMatch(html, /打开 SEC filing|主要终点/)
})

test('separates runtime health, capability coverage and real Shadow review counts', () => {
  const html = renderRadar()
  assert.match(html, /运行健康/)
  assert.match(html, /能力覆盖/)
  assert.match(html, /Shadow 复核/)
  assert.match(html, /<dt>已解析结果<\/dt><dd>4<\/dd>/)
  assert.match(html, /<dt>有帮助<\/dt><dd>2<\/dd>/)
  assert.match(html, /趋势机会[^<]*未接入/)
})

test('history request failure remains explicit and never becomes a trusted empty state', () => {
  const html = renderRadar({ closedItems: [], closedError: '历史数据读取失败' })
  assert.match(html, /历史数据读取失败/)
  assert.match(html, /role="alert"/)
  assert.doesNotMatch(html, /暂无历史机会/)
})

test('includes closed Trend episodes in history without clinical market-state wording', () => {
  const html = renderRadar({
    trendEnabled: true,
    trendStatus,
    trendClosedItems: [{ ...trend, id: 'trend-closed', lifecycle: 'CLOSED', phase: 'FADED' }],
  })
  assert.match(html, /trend-closed|MU/)
  assert.match(html, /趋势减弱/)
  assert.match(html, /价格趋势/)
})

test('renders credible loading, empty, degraded, stale and request error states', () => {
  const loading = renderRadar({ status: undefined, items: [], loading: true })
  assert.match(loading, /正在读取机会雷达/)

  const empty = renderRadar({ items: [] })
  assert.match(empty, /当前没有符合规则的活跃机会/)
  assert.doesNotMatch(empty, /TGTX 暂无机会/)

  const degraded = renderRadar({ status: { ...status, health: 'DEGRADED', sec: { ...status.sec, error: 'SEC 数据暂不可用' } }, items: [] })
  assert.match(degraded, /部分数据暂不可用/)
  assert.match(degraded, /SEC 数据暂不可用/)
  assert.match(degraded, /暂时无法确认是否有活跃机会/)
  assert.doesNotMatch(degraded, /当前没有符合规则的活跃机会/)

  const neverRun = renderRadar({ status: { ...status, health: 'NEVER_RUN', sec: { ...status.sec, lastSuccessAt: null } }, items: [] })
  assert.match(neverRun, /SEC 扫描尚未成功运行/)
  assert.doesNotMatch(neverRun, /当前没有符合规则的活跃机会/)

  const stale = renderRadar({ stale: true })
  assert.match(stale, /上次成功读取的数据/)

  const error = renderRadar({ status: undefined, items: [], error: 'API unavailable' })
  assert.match(error, /role="alert"/)
  assert.match(error, /API unavailable/)

  const partialFailure = renderRadar({ status, items: [], error: 'active list unavailable', stale: true })
  assert.match(partialFailure, /active list unavailable/)
  assert.doesNotMatch(partialFailure, /当前没有符合规则的活跃机会/)
})

test('keeps Trend empty evidence usable when SEC is degraded instead of collapsing both capabilities', () => {
  const html = renderRadar({
    status: { ...status, health: 'DEGRADED', sec: { ...status.sec, error: 'SEC 数据暂不可用' } },
    items: [], trendEnabled: true, trendStatus: { ...trendStatus, health: 'EMPTY', activeCount: 0 }, trendItems: [],
  })
  assert.match(html, /价格趋势扫描已完成/)
  assert.match(html, /SEC 数据暂不可用/)
  assert.doesNotMatch(html, /等待 SEC 扫描恢复后再判断/)
})

test('detail Drawer is labelled, modal, keyboard reachable and renders evidence as escaped text', () => {
  const detail: OpportunityDetailDto = {
    ...opportunity,
    source: { provider: 'SEC', accession: '0001', form: '8-K', filingUrl: 'https://www.sec.gov/Archives/edgar/data/1001316/example.htm', exhibitUrl: null, observedAt: opportunity.observedAt },
    facts: { phase: 'PHASE_3', resultType: 'TOPLINE', primaryEndpoint: 'MET', safety: 'NO_EXPLICIT_NEW_SIGNAL' },
    evidence: [{ fact: 'primaryEndpoint', excerpt: '<script>not markup</script>', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1001316/example.htm' }],
    market: { freshness: 'DELAYED', currentPrice: 40.08, currentPriceAt: opportunity.marketDataAt, candidateReturnPct: .86, spyReturnPct: .05, spyAdjustedReturnPct: .81 },
    qualificationReasons: ['PRIMARY_ENDPOINT_MET'],
    timeline: [{ id: 'state-1', trigger: 'MARKET_DATA', recordedAt: '2026-05-27T00:01:00.000Z', lifecycle: 'ACTIVE', marketState: 'DELAYED', extensionState: 'UNKNOWN', reason: '行情约延迟 15 分钟', marketDataAt: opportunity.marketDataAt }],
    outcomes: [{ horizon: '1H', status: 'RESOLVED', resolvedAt: '2026-05-27T16:00:00.000Z', returnPct: .86, spyAdjustedReturnPct: .81, targetDataAt: '2026-05-27T15:55:00.000Z' }],
    expiryCondition: '到期或事实失效时关闭',
    researchBoundary: '仅供 Shadow 研究复核。',
    degradedSections: [],
  }
  const html = renderRadar({ detail, feedbackError: '反馈未记录：服务暂不可用' })
  assert.match(html, /role="dialog"/)
  assert.match(html, /aria-modal="true"/)
  assert.match(html, /aria-labelledby="opportunity-detail-title"/)
  assert.match(html, /tabindex="-1"/)
  assert.match(html, /aria-label="关闭机会详情"/)
  assert.match(html, /&lt;script&gt;not markup&lt;\/script&gt;/)
  assert.doesNotMatch(html, /dangerouslySetInnerHTML/)
  assert.match(html, /USEFUL|有帮助/)
  assert.match(html, /NOISY|噪声/)
  assert.match(html, /MISLEADING|容易误解/)
  assert.match(html, /role="alert">反馈未记录：服务暂不可用/)
})

test('already watched opportunities show an immutable membership state and full analysis action', () => {
  const html = renderRadar({ watchlistSymbols: ['tgtx'] })
  assert.match(html, /已在自选/)
  assert.match(html, /全面分析/)
  assert.doesNotMatch(html, />加入自选</)
})

test('an in-flight Watchlist mutation disables another add attempt', () => {
  const html = renderRadar({ watchlistMutationPending: true })
  assert.match(html, /正在加入…/)
})
