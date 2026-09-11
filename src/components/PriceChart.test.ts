import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AssetSnapshot } from '../data/dashboard.ts'
import type { SignalLogEntry } from '../../server/db/signal-log.ts'
import type { ContributionComparison } from '../../server/market/contribution-comparison.ts'
import { buildChartModel, PriceChart } from './PriceChart.tsx'

const asset: AssetSnapshot = {
  id: 'QQQ',
  name: '纳斯达克 100 ETF',
  price: '684.47',
  change: '+0.65%',
  changeDirection: 'up',
  direction: 'BUY',
  stage: 'WATCH',
  confirmations: 0,
  confirmationsRequired: 2,
  source: 'Alpaca SIP',
  updated: '07/31 15:55',
  votes: [],
}

test('renders an explicit empty state without fake prices, markers, or volatility', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1D',
    onRangeChange: () => undefined,
    points: [],
  }))

  assert.match(html, /行情数据不可用/)
  assert.doesNotMatch(html, /0\.78%|买方证据|data-signal-marker|示例价格图|chart-price|chart-vwap/)
  assert.match(html, /开 不可用/)
  assert.match(html, /近1小时波动程度（年化）[^<]*<strong>不可用/)
})

test('renders supplied volatility instead of a fixed proxy value', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-07-30T20:00:00.000Z', open: 680, high: 682, low: 679, close: 681, volatility: 14.2 },
      { timestamp: '2026-07-31T20:00:00.000Z', open: 681, high: 688, low: 680, close: 687, volatility: 18.6 },
    ],
  }))

  assert.match(html, /18\.60%/)
  assert.doesNotMatch(html, /0\.78%/)
  assert.match(html, /chart-volatility/)
})

test('labels the price and VWAP lines in plain language and says the dashed line is not a forecast', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1D',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-07-31T13:30:00.000Z', close: 680, vwap: 679.5, volatility: 20 },
      { timestamp: '2026-07-31T13:35:00.000Z', close: 682, vwap: 680.2, volatility: 18 },
    ],
  }))

  assert.match(html, /价格（每5分钟收盘）/)
  assert.match(html, /当日平均成交价（VWAP）/)
  assert.match(html, /不是预测线/)
  assert.match(html, /chart-series-price/)
  assert.match(html, /chart-series-vwap/)
})

test('explains intraday realized volatility as a directionless one-hour shaking measure', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1D',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-07-31T14:30:00.000Z', close: 680, volatility: 20 },
      { timestamp: '2026-07-31T14:35:00.000Z', close: 681, volatility: 18 },
      { timestamp: '2026-07-31T14:40:00.000Z', close: 682, volatility: 14.35 },
    ],
  }))

  assert.match(html, /近1小时波动程度（年化）/)
  assert.match(html, /14\.35%/)
  assert.match(html, /本图整体缓和/)
  assert.match(html, /本图范围 14\.35%–20\.00%/)
  assert.match(html, /只表示价格抖动大小，不代表上涨或下跌方向/)
  assert.match(html, /开盘后需积累约1小时数据/)
})

test('identifies longer-range volatility as a 20-day daily-close measure', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-07-30T20:00:00.000Z', close: 681, volatility: 14.2 },
      { timestamp: '2026-07-31T20:00:00.000Z', close: 687, volatility: 18.6 },
    ],
  }))

  assert.match(html, /20日波动程度（年化）/)
  assert.match(html, /按每日收盘计算/)
  assert.doesNotMatch(html, /开盘后需积累约1小时数据/)
})

test('labels an in-progress daily bar honestly and excludes it from close-based wording', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-08-10T20:00:00.000Z', close: 570, volatility: 45.1 },
      { timestamp: '2026-08-11T17:40:00.000Z', close: 571.38, partial: true },
    ],
  }))

  assert.match(html, /价格（日线；今日未收盘）/)
  assert.match(html, /现 571\.38/)
  assert.match(html, /今日未收盘，不计入20日波动率/)
  assert.doesNotMatch(html, /价格（日线收盘）/)
})

const chartSignals: readonly SignalLogEntry[] = [
  {
    id: 1,
    asset: 'QQQ',
    loggedAt: '2026-07-30T18:02:00.000Z',
    marketDataAt: '2026-07-30T18:02:00.000Z',
    marketSession: '交易中',
    direction: 'BUY',
    stage: 'SETUP',
    buyEvidence: 3,
    sellEvidence: 0,
    price: 681.25,
    ruleVersion: 'v0.2-mvp',
    outcomes: {
      '1d': { horizon: '1d', returnPct: 1.2, resolvedAt: '2026-07-31T20:00:00.000Z' },
      '3d': { horizon: '3d' },
      '5d': { horizon: '5d' },
    },
  },
  {
    id: 2,
    asset: 'QQQ',
    loggedAt: '2026-07-31T19:55:00.000Z',
    marketDataAt: '2026-07-31T19:55:00.000Z',
    marketSession: '交易中',
    direction: 'BUY',
    stage: 'CONFIRMED',
    buyEvidence: 4,
    sellEvidence: 0,
    price: 687,
    ruleVersion: 'v0.2-mvp',
    outcomes: {
      '1d': { horizon: '1d' },
      '3d': { horizon: '3d' },
      '5d': { horizon: '5d' },
    },
  },
  {
    id: 3,
    asset: 'QQQ',
    loggedAt: '2026-08-01T14:00:00.000Z',
    marketDataAt: '2026-08-01T14:00:00.000Z',
    marketSession: '休市',
    direction: 'BUY',
    stage: 'INVALIDATED',
    buyEvidence: 0,
    sellEvidence: 2,
    price: 675,
    ruleVersion: 'v0.2-mvp',
    outcomes: {
      '1d': { horizon: '1d' },
      '3d': { horizon: '3d' },
      '5d': { horizon: '5d' },
    },
  },
]

const dailyPoints = [
  { timestamp: '2026-07-30T20:00:00.000Z', open: 680, high: 682, low: 679, close: 681, volatility: 14.2 },
  { timestamp: '2026-07-31T20:00:00.000Z', open: 681, high: 688, low: 680, close: 687, volatility: 18.6 },
]

test('renders real setup and confirmation decisions inside the existing price chart', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    signals: chartSignals,
  }))

  assert.match(html, /data-signal-marker="SETUP"/)
  assert.match(html, /data-signal-marker="CONFIRMED"/)
  assert.doesNotMatch(html, /data-signal-marker="INVALIDATED"/)
  assert.match(html, /记录价 681\.25/)
  assert.match(html, /1日 \+1\.20%/)
  assert.match(html, /规则 v0\.2-mvp/)
  assert.match(html, /真实历史决策/)
})

test('maps intraday decisions to the nearest real bar and daily decisions to the same New York trading date', () => {
  const intraday = [
    { timestamp: '2026-07-30T18:00:00.000Z', close: 680 },
    { timestamp: '2026-07-30T18:05:00.000Z', close: 682 },
  ]
  const intradayModel = buildChartModel(intraday, '1D', [chartSignals[0]])
  const dailyModel = buildChartModel(dailyPoints, '1M', chartSignals)

  assert.equal(intradayModel.markers.length, 1)
  assert.equal(intradayModel.markers[0].x, 0)
  assert.equal(dailyModel.markers.length, 2)
  assert.deepEqual(dailyModel.markers.map(({ x }) => x), [0, 800])
  assert.ok(dailyModel.markers.every(({ y }) => y >= 28 && y <= 218))
})

test('positions a delayed decision by its market-data timestamp while keeping the later decision time in its label', () => {
  const delayedSignal: SignalLogEntry = {
    ...chartSignals[0],
    loggedAt: '2026-07-30T18:20:00.000Z',
    marketDataAt: '2026-07-30T18:05:00.000Z',
  }
  const points = [
    { timestamp: '2026-07-30T18:00:00.000Z', close: 680 },
    { timestamp: '2026-07-30T18:05:00.000Z', close: 682 },
  ]
  const model = buildChartModel(points, '1D', [delayedSignal])
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1D',
    onRangeChange: () => undefined,
    points,
    signals: [delayedSignal],
  }))

  assert.equal(model.markers[0].x, 800)
  assert.match(html, /美东 07\/30 14:20/)
})

test('keeps an outlying decision price visible and renders invalidation as a red cross', () => {
  const outlyingSignal: SignalLogEntry = {
    ...chartSignals[2],
    loggedAt: '2026-07-31T18:00:00.000Z',
    marketDataAt: '2026-07-31T18:00:00.000Z',
    price: 720,
  }
  const model = buildChartModel(dailyPoints, '6M', [outlyingSignal])
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '6M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    signals: [outlyingSignal],
  }))

  assert.equal(model.markers.length, 1)
  assert.ok(model.markers[0].y >= 28 && model.markers[0].y <= 218)
  assert.match(html, /data-signal-marker="INVALIDATED"/)
  assert.match(html, /signal-invalidated-shape/)
  assert.match(html, /买入信号失效/)
})

test('renders fixed-size HTML markers outside the stretched price SVG', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    signals: chartSignals,
  }))

  assert.match(html, /class="signal-marker-layer"/)
  assert.match(html, /class="signal-marker-shape signal-dot-shape"/)
  assert.doesNotMatch(html, /<circle class="signal-dot-shape"/)
  assert.doesNotMatch(html, /<button[^>]+data-signal-marker/)
  assert.match(html, /role="img"[^>]+data-signal-marker|data-signal-marker[^>]+role="img"/)
})

test('separates colliding long-range markers while preserving their real anchors', () => {
  const sameDaySignals = [0, 1, 2].map((index): SignalLogEntry => ({
    ...chartSignals[0],
    id: 20 + index,
    marketDataAt: '2026-07-31T18:00:00.000Z',
    loggedAt: `2026-07-31T18:0${index}:00.000Z`,
    price: 687,
  }))
  const model = buildChartModel(dailyPoints, '6M', sameDaySignals)

  assert.equal(new Set(model.markers.map(({ x }) => x)).size, 1)
  assert.equal(new Set(model.markers.map(({ y }) => y)).size, 1)
  assert.equal(new Set(model.markers.map(({ displayY }) => displayY)).size, 3)
  assert.ok(model.markers.some(({ displayY, y }) => displayY !== y))
})

test('connects a daily decision price back to that day close on the price line', () => {
  const model = buildChartModel(dailyPoints, '1M', [chartSignals[0]])
  const marker = model.markers[0]

  assert.notEqual(marker.y, marker.lineY)
  assert.equal(marker.anchorX, marker.x)
})

const researchComparison: ContributionComparison = {
  status: 'RESEARCHING',
  methodVersion: 'monthly-extra-v2',
  ruleVersion: 'v0.2-mvp',
  asOf: '2026-07-31T20:00:00.000Z',
  cohortStartedAt: '2026-07-15T20:00:00.000Z',
  confirmedCount: 2,
  executedCount: 1,
  maturedSampleCount: 1,
  pendingCount: 1,
  requiredSamples: 20,
  requiredContributions: 20,
  contributions: 0,
  contributionAmount: 100,
  slippageBps: 5,
  entries: [],
  radar: { contributed: 0, invested: 0, cash: 0, units: 0, fees: 0, totalValue: 0 },
  fixedDca: { contributed: 0, invested: 0, cash: 0, units: 0, fees: 0, totalValue: 0 },
  conclusionAllowed: false,
}

test('shows an honest in-chart research state without performance claims below 20 samples', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    comparison: researchComparison,
  }))

  assert.match(html, /买点验证/)
  assert.match(html, /研究中/)
  assert.match(html, /确认事件<\/span><strong>2/)
  assert.match(html, /实际执行<\/span><strong>1/)
  assert.match(html, /成熟样本<\/span><strong>1 \/ 20/)
  assert.match(html, /月度基准批次[^0]*0 \/ 20/)
  assert.match(html, /当前规则 v0\.2-mvp · 样本自 2026-07-15 起累计/)
  assert.match(html, /首个完整月度基准批次从 2026年8月开始/)
  assert.match(html, /前向记录，非历史回填/)
  assert.match(html, /成熟样本和月度基准批次均达到 20 个前/)
  assert.doesNotMatch(html, /初步差异|雷达等待确认<\/span><strong>/)
})

test('shows only current-rule chart markers by default and offers legacy history separately', () => {
  const currentSetup: SignalLogEntry = {
    ...chartSignals[0],
    id: 10,
    ruleVersion: 'v0.3-mvp',
  }
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    signals: [chartSignals[1], currentSetup],
    comparison: { ...researchComparison, ruleVersion: 'v0.3-mvp' },
  }))

  assert.match(html, /data-signal-marker="SETUP"/)
  assert.doesNotMatch(html, /data-signal-marker="CONFIRMED"/)
  assert.match(html, /显示 1 个历史版本信号/)
  assert.match(html, /当前规则决策/)
})

test('shows preliminary radar and fixed-DCA returns only when the sample gate is open', () => {
  const comparison: ContributionComparison = {
    ...researchComparison,
    status: 'PRELIMINARY',
    confirmedCount: 20,
    executedCount: 20,
    maturedSampleCount: 20,
    contributions: 20,
    radar: { contributed: 300, invested: 200, cash: 100, units: 2, fees: 0.1, totalValue: 320, returnPct: 6.67 },
    fixedDca: { contributed: 300, invested: 300, cash: 0, units: 3, fees: 0.15, totalValue: 312, returnPct: 4 },
    differencePctPoints: 2.67,
    conclusionAllowed: true,
  }
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '6M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    comparison,
  }))

  assert.match(html, /雷达等待确认/)
  assert.match(html, /\+6\.67%/)
  assert.match(html, /固定月度定投/)
  assert.match(html, /\+4\.00%/)
  assert.match(html, /\+2\.67 个百分点/)
})
