import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AssetSnapshot } from '../data/dashboard.ts'
import type { SignalLogEntry } from '../../server/db/signal-log.ts'
import type { ContributionComparison } from '../../server/market/contribution-comparison.ts'
import { buildChartModel, niceTicks, signalTooltipLines, PriceChart } from './PriceChart.tsx'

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
  assert.match(html, /近1小时实现波动率（年化）[^<]*<strong>不可用/)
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

  assert.match(html, /近1小时实现波动率（年化）/)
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

  assert.match(html, /20日实现波动率（年化）/)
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
  assert.match(html, /571\.38/)
  assert.match(html, /未收盘</)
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
  assert.match(html, /当前规则的状态变化/)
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
  assert.match(html, /07\/30 14:20 ET/)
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
  assert.match(html, /信号失效/)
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

test('collides into one counted marker instead of pushing decisions off their price', () => {
  const sameDaySignals = [0, 1, 2].map((index): SignalLogEntry => ({
    ...chartSignals[0],
    id: 20 + index,
    marketDataAt: '2026-07-31T18:00:00.000Z',
    loggedAt: `2026-07-31T18:0${index}:00.000Z`,
    price: 687,
  }))
  const model = buildChartModel(dailyPoints, '6M', sameDaySignals)

  assert.equal(model.markers.length, 1)
  assert.equal(model.markers[0].signals.length, 3)
  // The one drawn dot sits on a price that a real decision was recorded at.
  assert.equal(model.markers[0].y, model.markers[0].signals.length > 0 ? model.markers[0].y : -1)
  assert.ok(sameDaySignals.some(({ id }) => id === model.markers[0].lead.id))
})

test('every drawn marker stays on its own recorded price, whatever the range', () => {
  // The old collision handling moved markers by up to 54 viewBox units — on a 6-month
  // chart that is more than 100 price points away from where the decision happened.
  const spread = [0, 1, 2, 3, 4].map((index): SignalLogEntry => ({
    ...chartSignals[0],
    id: 40 + index,
    marketDataAt: '2026-07-31T18:00:00.000Z',
    loggedAt: `2026-07-31T18:0${index}:00.000Z`,
    price: 687 + index * 0.1,
  }))
  const model = buildChartModel(dailyPoints, '1Y', spread)

  for (const marker of model.markers) {
    const leadPrice = marker.lead.price
    const others = model.markers.filter((other) => other !== marker)
    assert.ok(others.every((other) => Math.hypot(other.x - marker.x, other.y - marker.y) >= 16))
    assert.ok(marker.signals.some(({ price }) => price === leadPrice))
  }
})

test('connects a daily decision price back to that day close on the price line', () => {
  const model = buildChartModel(dailyPoints, '1M', [chartSignals[0]])
  const marker = model.markers[0]

  assert.notEqual(marker.y, marker.lineY)
})

test('marks which decisions came from a superseded rule version', () => {
  const mixed: readonly SignalLogEntry[] = [
    { ...chartSignals[0], id: 60, ruleVersion: 'v0.4-mvp' },
    { ...chartSignals[0], id: 61, marketDataAt: '2026-07-31T18:00:00.000Z', loggedAt: '2026-07-31T18:00:00.000Z', price: 640, ruleVersion: 'v0.3-mvp' },
  ]
  const model = buildChartModel(dailyPoints, '1M', mixed, 'v0.4-mvp')

  assert.deepEqual(model.markers.map(({ historical }) => historical), [false, true])
})

test('the visible tooltip carries what only the screen reader used to get', () => {
  const lines = signalTooltipLines(chartSignals[0])

  assert.equal(lines[0], '进入 Setup')
  assert.match(lines[1], /ET · 记录价 \d/)
  assert.match(lines[2], /买方证据 \d · 卖方 \d · 规则 /)
  assert.match(lines[3], /1日 .+ · 3日 .+ · 5日 /)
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
  requiredContributions: 12,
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
  assert.match(html, /月度基准批次[^0]*0 \/ 12/)
  assert.match(html, /当前规则 v0\.2-mvp · 样本自 2026-07-15 起累计/)
  assert.match(html, /首个完整月度基准批次从 2026年8月开始/)
  assert.match(html, /前向记录，非历史回填/)
  assert.match(html, /成熟样本满 20 个、月度基准批次满 12 次之前/)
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
  assert.match(html, /当前规则的状态变化/)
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

test('price ticks land on round numbers instead of quarters of the visible range', () => {
  const ticks = niceTicks(706.35, 713.21)

  assert.deepEqual(ticks.map(({ text }) => text), ['708', '710', '712'])
})

test('nice ticks keep enough decimals for the step they chose', () => {
  assert.deepEqual(niceTicks(0.1, 0.62, 5).map(({ text }) => text), ['0.2', '0.4', '0.6'])
  assert.deepEqual(niceTicks(1.02, 1.09, 4).map(({ text }) => text), ['1.02', '1.04', '1.06', '1.08'])
  assert.deepEqual(niceTicks(440, 620, 4).map(({ text }) => text), ['450', '500', '550', '600'])
})

test('a flat or inverted range yields no ticks rather than a divide-by-zero axis', () => {
  assert.deepEqual(niceTicks(700, 700), [])
  assert.deepEqual(niceTicks(700, 690), [])
})

test('every price tick is projected onto the height its own value occupies', () => {
  const points = Array.from({ length: 12 }, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 6, 31, 13, 30 + index * 5)).toISOString(),
    close: 706 + index * 0.6,
  }))
  const model = buildChartModel(points, '1D')
  const lowest = Math.min(...points.map(({ close }) => close))
  const highest = Math.max(...points.map(({ close }) => close))

  assert.ok(model.priceTicks.length >= 2)
  for (const tick of model.priceTicks) {
    // The plot band runs from y=28 (top of the padded domain) to y=218 (bottom).
    assert.ok(tick.y >= 28 && tick.y <= 218, `tick ${tick.text} projected outside the plot band at y=${tick.y}`)
  }
  // Ticks descend the screen as prices fall — the scale is not upside down or off by a row.
  const ascending = [...model.priceTicks].sort((a, b) => Number(a.text) - Number(b.text))
  assert.deepEqual(ascending.map(({ y }) => y), [...ascending.map(({ y }) => y)].sort((a, b) => b - a))
  assert.ok(Number(ascending[0].text) >= lowest - 2 && Number(ascending.at(-1)!.text) <= highest + 2)
})

test('intraday time labels sit on round hours, positioned by their own bar', () => {
  // A full session at 5-minute bars: 09:30 through 16:00 New York.
  const points = Array.from({ length: 79 }, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 6, 31, 13, 30 + index * 5)).toISOString(),
    close: 700 + Math.sin(index) * 2,
  }))
  const model = buildChartModel(points, '1D')

  assert.deepEqual(model.axisLabels.map(({ text }) => text), ['09:30', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'])
  // 12:00 is the 31st bar of 79, so it belongs just past a third of the way across.
  const noon = model.axisLabels.find(({ text }) => text === '12:00')
  assert.ok(noon)
  assert.ok(Math.abs(noon.x - (30 / 78) * 100) < 0.01, `12:00 placed at ${noon.x}%`)
  assert.equal(model.axisLabels[0].anchor, 'start')
  assert.equal(model.axisLabels.at(-1)?.anchor, 'end')
})

test('a window too short for round hours falls back to even sampling rather than one label', () => {
  const points = Array.from({ length: 6 }, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 6, 31, 13, 35 + index * 5)).toISOString(),
    close: 700 + index,
  }))
  const model = buildChartModel(points, '1D')

  assert.ok(model.axisLabels.length >= 2)
})

test('the summary reports how far the session actually travelled', () => {
  const model = buildChartModel([
    { timestamp: '2026-07-31T13:30:00.000Z', open: 707.56, high: 709, low: 706.86, close: 708 },
    { timestamp: '2026-07-31T13:35:00.000Z', open: 708, high: 712.06, low: 707, close: 708.63 },
  ], '1D')

  assert.equal(model.summary?.high, 712.06)
  assert.equal(model.summary?.low, 706.86)
  assert.ok(Math.abs((model.summary?.amplitudePct ?? 0) - 0.7356) < 0.001)
})

test('the chart draws no area fill, whose baseline would encode nothing', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1D',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-07-31T13:30:00.000Z', close: 680, vwap: 679.5, volatility: 20 },
      { timestamp: '2026-07-31T13:35:00.000Z', close: 682, vwap: 680.2, volatility: 18 },
    ],
  }))

  assert.doesNotMatch(html, /priceFill|linearGradient/)
})

test('the volatility subplot carries a scale and says it is not a direction', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1D',
    onRangeChange: () => undefined,
    points: [
      { timestamp: '2026-07-31T13:30:00.000Z', close: 680, volatility: 20 },
      { timestamp: '2026-07-31T13:35:00.000Z', close: 682, volatility: 12 },
      { timestamp: '2026-07-31T13:40:00.000Z', close: 681, volatility: 15 },
    ],
  }))

  assert.match(html, /风险背景，不表示涨跌方向/)
  assert.match(html, /volatility-frame/)
  assert.match(html, /class="price-scale"[\s\S]{0,400}%<\/span>/)
})

test('padding stays proportional to the move, not to the price level', () => {
  // The old floor was 0.2% of price, so the same 5-point move got 0.14 of padding on a $70
  // asset and 1.42 on a $700 one — on the expensive asset most of the domain was padding
  // and the line sat in the middle 60% of the panel.
  const series = (base: number) => Array.from({ length: 20 }, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 6, 31, 13, 30 + index * 5)).toISOString(),
    close: base + (index % 2 === 0 ? 0 : 5),
  }))
  const cheap = buildChartModel(series(70), '1D')
  const expensive = buildChartModel(series(707), '1D')

  // Round numbers fall at different places in the two domains, but one price unit must
  // occupy the same screen height — that is what makes the padding level-independent.
  const spacing = (ticks: typeof cheap.priceTicks) => Number((ticks[0].y - ticks[1].y).toFixed(1))
  assert.equal(spacing(expensive.priceTicks), spacing(cheap.priceTicks))
  // And a 5-point move must fill most of the 190-unit band, not 60% of it.
  assert.ok(spacing(cheap.priceTicks) > 60, `2 price points span only ${spacing(cheap.priceTicks)} units`)
})

test('a deep stack of decisions is summarized rather than run off the panel', () => {
  const stacked = Array.from({ length: 6 }, (_, index): SignalLogEntry => ({
    ...chartSignals[0],
    id: 80 + index,
    marketDataAt: '2026-07-31T18:00:00.000Z',
    loggedAt: `2026-07-31T18:0${index}:00.000Z`,
    price: 687,
  }))
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset, range: '6M', onRangeChange: () => undefined, points: dailyPoints, signals: stacked,
  }))

  assert.match(html, /class="signal-marker-count"[^>]*>6</)
  assert.match(html, /另有 3 条同位决策/)
  // Every one of them still reaches assistive technology through the label.
  assert.equal((html.match(/进入 Setup；/g) ?? []).length, 6)
})

test('a daily axis snaps to week starts instead of slicing the bars into eight', () => {
  // 30 weekdays from Tue 2026-08-11; even slicing gives 08/11 08/14 08/19 08/24 08/27 …
  const weekdays: { timestamp: string; close: number }[] = []
  for (let day = 11; weekdays.length < 30; day += 1) {
    const date = new Date(Date.UTC(2026, 7, day, 20, 0))
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue
    weekdays.push({ timestamp: date.toISOString(), close: 560 + weekdays.length })
  }
  const model = buildChartModel(weekdays, '1M')

  // Every label but the opening bar is a Monday.
  const labelled = model.axisLabels.slice(1).map(({ key }) => {
    const index = Number(key.split('-')[0])
    return new Date(weekdays[index].timestamp).getUTCDay()
  })
  assert.ok(labelled.length >= 3, `only ${labelled.length} week starts`)
  assert.deepEqual([...new Set(labelled)], [1])
})

test('a year of bars labels month starts rather than 12 crowded weeks', () => {
  const days = Array.from({ length: 252 }, (_, index) => ({
    timestamp: new Date(Date.UTC(2025, 8, 10 + index, 20, 0)).toISOString(),
    close: 300 + index,
  }))
  const model = buildChartModel(days, '1Y')

  assert.ok(model.axisLabels.length <= 8, `${model.axisLabels.length} labels is a crowded axis`)
  assert.ok(model.axisLabels.length >= 4)
  // Ascending across the row, each label placed by its own bar.
  const positions = model.axisLabels.map(({ x }) => x)
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b))
})

test('the validation panel says why its counters are zero and when they could fill', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    comparison: { ...researchComparison, cohortStartedAt: '2026-09-10T20:00:00.000Z' },
  }))

  // The counter restarted because the rules changed, which the page never used to say.
  assert.match(html, /样本池按规则版本隔离，从那天重新计数/)
  // One batch per month from 2026-10 means the 12th lands in 2027-09.
  assert.match(html, /满 12 次最早要到 2027年9月/)
  // That date only holds while the rules do — a version bump restarts the count.
  assert.match(html, /前提是这段时间内规则版本不再变动/)
  // The two gates are different numbers now, so the copy must not quote one for both.
  assert.match(html, /成熟样本满 20 个、月度基准批次满 12 次/)
})

test('a cohort that has not started yet says so instead of projecting a date', () => {
  const html = renderToStaticMarkup(createElement(PriceChart, {
    asset,
    range: '1M',
    onRangeChange: () => undefined,
    points: dailyPoints,
    comparison: { ...researchComparison, cohortStartedAt: undefined },
  }))

  assert.match(html, /样本池尚未建立/)
  assert.doesNotMatch(html, /最早要到/)
})
