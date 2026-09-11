import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { assets, pulseMetrics } from '../data/dashboard.ts'
import { quickViewByAsset } from '../data/quickDashboard.ts'
import type { ChartRanges, DashboardMeta } from '../api/dashboard.ts'
import { AdvancedDashboard } from './AdvancedDashboard.tsx'

const EMPTY_CHARTS: ChartRanges = { '1D': [], '5D': [], '1M': [], '3M': [], '6M': [], '1Y': [] }

const META: DashboardMeta = {
  status: 'partial',
  generatedAt: '2026-09-10T20:40:19.000Z',
  stageThresholds: { watchSectors: 2, setupSectors: 3 },
  delayedByMinutes: 15,
  marketSession: '盘后',
  providers: [
    { id: 'alpaca', label: 'Alpaca 完整 SIP', ok: true, cadence: 'delayed-15m', message: '' },
    { id: 'massive', label: 'Massive Indices', ok: false, cadence: 'eod', message: '' },
  ],
}

function baseProps(assetId: 'SPY' | 'QQQ' | 'SMH') {
  const activeAsset = assets.find((item) => item.id === assetId)
  assert.ok(activeAsset)
  return {
    assets,
    selectedAsset: assetId,
    activeAsset,
    selectedSector: 'price',
    onSelectAsset: () => undefined,
    onSelectSector: () => undefined,
    quickView: quickViewByAsset[assetId],
    pulseMetrics,
    charts: EMPTY_CHARTS,
    range: '1D',
    onRangeChange: () => undefined,
    meta: META,
  } as const
}

function render(assetId: 'SPY' | 'QQQ' | 'SMH' = 'SMH') {
  return renderToStaticMarkup(createElement(AdvancedDashboard, baseProps(assetId)))
}

test('the hero states the action, both evidence sides, and what the stage is waiting on', () => {
  const html = render('SMH')

  assert.match(html, /当前动作/)
  assert.match(html, /主要支持/)
  assert.match(html, /主要阻碍/)
  assert.match(html, /第 3 个独立方向证据（当前 2\/3）/)
})

test('the evidence balance never files a vote under 支持 when it argues the other way', () => {
  const html = render('SPY')

  // SPY carries one buy and one sell vote: with no lead, both are obstacles.
  assert.match(html, /支持（0）/)
  assert.match(html, /阻碍（2）/)
  assert.match(html, /暂无支持当前方向的板块/)
})

test('the stage path marks exactly one current step for assistive technology', () => {
  const html = render('SMH')

  assert.equal((html.match(/aria-current="step"/g) ?? []).length, 1)
  assert.match(html, /失效/)
})

test('the upgrade and invalidation conditions come from the live copy, not from prose', () => {
  const html = render('SMH')
  const smh = quickViewByAsset.SMH

  assert.match(html, /升级条件（进入确认）/)
  assert.match(html, new RegExp(smh.missing[0]))
  assert.match(html, /失效条件（回落至观察）/)
  assert.match(html, new RegExp(smh.invalidation[0]))
})

test('the pulse band groups its readings by why they are on the page', () => {
  const html = render('SMH')

  assert.match(html, /<h3>方向 \/ 风险资产/)
  assert.match(html, /<h3>风险背景/)
  assert.match(html, /<h3>宏观背景/)
})

test('the page reads conclusion first, then evidence, then audit', () => {
  const html = render('SMH')
  const order = ['证据天平', '阶段路径', '价格趋势与技术指标', '市场环境脉搏', '六大分析板块',
    '板块投票背后的阈值', '原始数据与审计', '查看全部信号历史']
  const positions = order.map((heading) => html.indexOf(heading))

  assert.ok(positions.every((position) => position >= 0), `missing section: ${order[positions.indexOf(-1)]}`)
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b))
})

test('the audit layer and the full history sit behind the analysis, not inside it', () => {
  const html = render('SMH')

  // The chart is the page's primary evidence: nothing may share its row.
  assert.match(html, /adv-chart-panel/)
  assert.doesNotMatch(html, /adv-row-chart/)
  // Full history and the leverage cards are collapsed, not part of the reading path.
  assert.match(html, /<details class="adv-drawer"><summary>查看全部信号历史/)
})

test('the context sectors carry the proxy and non-voting disclaimers', () => {
  const html = renderToStaticMarkup(createElement(AdvancedDashboard, {
    ...baseProps('SMH'),
    details: {
      price: [], breadth: [], rotation: [], crossAsset: [],
      volatility: [{ metric: '20 日实现波动率', current: '17.93%', threshold: '—', trend: '—', contribution: '—', freshness: '实时' }],
      sentiment: [{ metric: 'Fear & Greed', current: '未接入', threshold: '—', trend: '—', contribution: '不投票', freshness: '—' }],
    },
  }))

  assert.match(html, /使用标的实现波动率/)
  assert.match(html, /当前代理：20 日实现波动率 17\.93%，不等同于期权波动率指数/)
  assert.match(html, /Fear &amp; Greed 未接入/)
  assert.match(html, /只作背景，不参与方向投票/)
})

test('an unavailable volatility index is named as unavailable, never quietly proxied', () => {
  const html = renderToStaticMarkup(createElement(AdvancedDashboard, {
    ...baseProps('SPY'),
    details: {
      price: [], breadth: [], rotation: [], crossAsset: [], sentiment: [],
      volatility: [{ metric: 'VIX', current: '不可用', threshold: '—', trend: '—', contribution: '—', freshness: '过期' }],
    },
  }))

  assert.match(html, /VIX 精确指数不可用/)
})

test('the six sectors are grouped by whether they can move the direction at all', () => {
  const html = render('SMH')

  assert.match(html, /方向证据（决定方向投票）/)
  assert.match(html, /风险与背景（不参与方向投票）/)
  assert.equal((html.match(/adv-sector-tile is-/g) ?? []).length, 6)
})

test('the audit block names the failing provider instead of reporting everything healthy', () => {
  const html = render('SMH')

  assert.match(html, /Massive Indices（不可用）/)
  assert.match(html, /部分数据降级/)
  assert.match(html, /SQLite（本地）/)
  assert.match(html, /15 分钟/)
})
