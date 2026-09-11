import assert from 'node:assert/strict'
import test from 'node:test'

import type { AssetSnapshot } from '../../src/data/dashboard.ts'
import type { SectorVote, SignalStage } from '../../src/types.ts'
import { loadRuleConfig } from '../config/rules.ts'
import type { MarketBar } from '../providers/types.ts'
import {
  buildInputWatermark,
  buildDetails,
  buildTenYearYieldPulse,
  buildQuickView,
  buildVotes,
  calculateSharedMetrics,
  resolveVolatilityIndices,
  resolveVolatilityContext,
  resolveDailyHistoryStart,
  type AssetMetrics,
  type SharedMarketMetrics,
} from './dashboard-service.ts'

test('US10Y pulse displays the percentage change from the previous valid trading day', () => {
  assert.deepEqual(buildTenYearYieldPulse({
    series: 'DGS10',
    value: 4.68,
    previous: 4.61,
    timestamp: '2026-08-14T21:00:00.000Z',
  }), {
    label: 'US10Y',
    value: '4.68%',
    change: '+1.52%',
    movement: 'up',
    frequency: 'EOD',
  })
})

test('US10Y pulse keeps the current yield from looking unavailable without a previous trading day', () => {
  assert.deepEqual(buildTenYearYieldPulse({
    series: 'DGS10',
    value: 4.68,
    timestamp: '2026-08-14T21:00:00.000Z',
  }), {
    label: 'US10Y',
    value: '4.68%',
    change: '暂无日变化',
    movement: 'neutral',
    frequency: 'EOD',
  })
})

const rules = loadRuleConfig()

function asset(
  stage: SignalStage,
  votes: readonly SectorVote[],
  confirmations = 0,
  confirmationChecks?: AssetSnapshot['confirmationChecks'],
): AssetSnapshot {
  return {
    id: 'QQQ',
    name: '纳斯达克 100 ETF',
    price: '687.92',
    change: '+0.65%',
    changeDirection: 'up',
    direction: 'BUY',
    stage,
    confirmations,
    confirmationsRequired: rules.confirmation.requiredCount,
    source: 'Alpaca 完整 SIP · 常规交易时段',
    updated: '07/31 15:55',
    votes,
    confirmationChecks,
  }
}

const metric: AssetMetrics = {
  symbol: 'QQQ',
  price: 687.92,
  change: 0.65,
  timestamp: '2026-07-31T19:55:00.000Z',
  rsi6: 28,
  return5: -2,
  drawdown25: -5,
  drawdown252: -10,
  realizedVolatility: 17.93,
  sessionVwap: 687.1,
  vwapDistance: 0.12,
}

const shared: SharedMarketMetrics = {
  iwmSpy: -1.07,
  rspSpy: undefined,
  smhQqq: undefined,
  xlyXlp: 0,
  hygLqd: 0.3,
  tltReturn: undefined,
  uupReturn: -1.43,
}

const buy = (sector: SectorVote['sector'], label: string): SectorVote => ({
  sector,
  direction: 'BUY',
  strength: 'WATCH',
  label,
})
const sell = (sector: SectorVote['sector'], label: string): SectorVote => ({
  sector,
  direction: 'SELL',
  strength: 'WATCH',
  label,
})
const neutral = (sector: SectorVote['sector'], label: string): SectorVote => ({
  sector,
  direction: 'NEUTRAL',
  strength: 'NORMAL',
  label,
})

function marketBar(timestamp: string, close: number): MarketBar {
  return { timestamp, open: close, high: close, low: close, close, volume: 1_000 }
}

test('aligns cross-asset relative returns by New York trading date', () => {
  const sharedMetrics = calculateSharedMetrics({
    IWM: [
      marketBar('2026-07-24T20:00:00.000Z', 100),
      marketBar('2026-07-27T20:00:00.000Z', 100),
      marketBar('2026-07-28T20:00:00.000Z', 101),
      marketBar('2026-07-29T20:00:00.000Z', 102),
      marketBar('2026-07-30T20:00:00.000Z', 103),
      marketBar('2026-07-31T20:00:00.000Z', 104),
      marketBar('2026-08-03T20:00:00.000Z', 105),
    ],
    SPY: [
      marketBar('2026-07-24T20:00:00.000Z', 200),
      marketBar('2026-07-27T20:00:00.000Z', 200),
      marketBar('2026-07-28T20:00:00.000Z', 200),
      // SPY is missing 07/29; array-index alignment would shift every later pair.
      marketBar('2026-07-30T20:00:00.000Z', 200),
      marketBar('2026-07-31T20:00:00.000Z', 200),
      marketBar('2026-08-03T20:00:00.000Z', 200),
    ],
  }, new Date('2026-08-03T21:00:00.000Z'))

  assert.equal(sharedMetrics.iwmSpy, 5)
})

test('uses the latest completed session when Alpaca includes an in-progress daily bar', () => {
  const completedDates = [
    '2026-07-24T04:00:00.000Z',
    '2026-07-27T04:00:00.000Z',
    '2026-07-28T04:00:00.000Z',
    '2026-07-29T04:00:00.000Z',
    '2026-07-30T04:00:00.000Z',
    '2026-07-31T04:00:00.000Z',
  ]
  const series = (start: number, partialClose: number) => [
    ...completedDates.map((timestamp, index) => marketBar(timestamp, start + index)),
    marketBar('2026-08-03T04:00:00.000Z', partialClose),
  ]
  const daily = {
    SPY: series(100, 999),
    IWM: series(50, 999),
    HYG: series(80, 999),
    LQD: completedDates.map((timestamp) => marketBar(timestamp, 100)).concat(marketBar('2026-08-03T04:00:00.000Z', 999)),
    UUP: series(40, 999),
  }

  const sharedMetrics = calculateSharedMetrics(daily, new Date('2026-08-03T19:31:00.000Z'))

  assert.equal(sharedMetrics.iwmSpy, 4.76)
  assert.equal(sharedMetrics.hygLqd, 6.25)
  assert.equal(sharedMetrics.uupReturn, 12.5)
  assert.equal(daily.UUP.length, 7)
})

test('stale non-core series cannot cast a vote through shared metrics', () => {
  const daily = {
    HYG: Array.from({ length: 6 }, (_, index) => marketBar(`2026-07-${String(24 + index).padStart(2, '0')}T20:00:00.000Z`, 100 + index)),
    LQD: Array.from({ length: 6 }, (_, index) => marketBar(`2026-07-${String(24 + index).padStart(2, '0')}T20:00:00.000Z`, 100)),
  }

  assert.equal(calculateSharedMetrics(daily, new Date('2026-08-03T21:00:00.000Z')).hygLqd, undefined)
})

test('daily history always retains indicator and chart lookback while preserving an older cohort', () => {
  const now = new Date('2026-08-03T20:00:00.000Z')
  assert.equal(resolveDailyHistoryStart(now, '2026-07-01T00:00:00.000Z').toISOString(), '2025-05-30T20:00:00.000Z')
  assert.equal(resolveDailyHistoryStart(now, '2024-01-01T00:00:00.000Z').toISOString(), '2023-12-25T00:00:00.000Z')
})

test('input watermark includes stable latest timestamps for all actual signal inputs', () => {
  const daily = {
    SPY: [marketBar('2026-07-31T20:00:00.000Z', 100)],
    HYG: [marketBar('2026-07-31T20:00:00.000Z', 80)],
  }
  const intraday = { SPY: [marketBar('2026-07-31T19:55:00.000Z', 100)] }
  const watermark = buildInputWatermark(daily, intraday, [
    { symbol: 'VIX', value: 20, timestamp: '2026-07-31T20:00:00.000Z' },
  ])

  assert.match(watermark, /^market-input:v1:[a-f0-9]{64}$/)
  assert.equal(watermark, buildInputWatermark(daily, intraday, [
    { symbol: 'VIX', value: 20, timestamp: '2026-07-31T20:00:00.000Z' },
  ]))
  assert.notEqual(watermark, buildInputWatermark(daily, intraday, [
    { symbol: 'VIX', value: 21, timestamp: '2026-07-31T20:00:00.000Z' },
  ]))
  assert.notEqual(watermark, buildInputWatermark({
    ...daily,
    HYG: [marketBar('2026-08-03T20:00:00.000Z', 81)],
  }, intraday, [{ symbol: 'VIX', value: 20, timestamp: '2026-07-31T20:00:00.000Z' }]))
})

test('stale volatility indices cannot vote and asset details use the selected asset proxy', () => {
  const staleVix = { symbol: 'VIX' as const, value: 99, timestamp: '2026-07-31T20:00:00.000Z' }
  const now = new Date('2026-08-04T14:30:00.000Z')
  const spyMetric = { ...metric, symbol: 'SPY' as const, realizedVolatility: 10 }
  const votes = buildVotes(spyMetric, { VIX: staleVix }, {
    iwmSpy: undefined, rspSpy: undefined, smhQqq: undefined, xlyXlp: undefined,
    hygLqd: undefined, tltReturn: undefined, uupReturn: undefined,
  }, rules, now)

  assert.equal(votes.find(({ sector }) => sector === 'volatility')?.direction, 'NEUTRAL')
  assert.equal(buildDetails(spyMetric, { VIX: staleVix }, shared, rules, now).volatility[0]?.metric, 'VIX')
  assert.equal(buildDetails(spyMetric, { VIX: staleVix }, shared, rules, now).volatility[0]?.current, '不可用')
  assert.equal(buildDetails({ ...metric, symbol: 'SMH' }, {}, shared, rules, now).volatility[0]?.metric, '20 日实现波动率')
})

test('quick copy rejects stale VXN and names the realized-volatility fallback honestly', () => {
  const now = new Date('2026-08-04T14:30:00.000Z')
  const staleVxn = { symbol: 'VXN' as const, value: 99, timestamp: '2026-07-31T20:00:00.000Z' }
  const quick = buildQuickView(asset('CONFIRMED', [
    buy('price', '价格进入超卖观察区'),
    neutral('volatility', '波动率压力正常'),
    buy('breadth', '宽度代理偏弱'),
    buy('crossAsset', '信用代理走强'),
  ]), metric, { VXN: staleVxn }, shared, rules, now)
  const volatility = quick.metrics.find(({ sector }) => sector === 'volatility')

  assert.match(volatility?.value ?? '', /实现波动代理 17\.93%/)
  assert.doesNotMatch(volatility?.value ?? '', /VXN 99/)
})

test('stale VXN resolves to a computed proxy for every downstream quality consumer', () => {
  const context = resolveVolatilityContext(metric, {
    VXN: { symbol: 'VXN', value: 99, timestamp: '2026-07-31T20:00:00.000Z' },
  }, new Date('2026-08-04T14:30:00.000Z'))

  assert.equal(context.exactReading, undefined)
  assert.equal(context.activeValue, metric.realizedVolatility)
  assert.equal(context.isProxy, true)
  assert.equal(context.provider, 'computed')
})

test('quick copy keeps a fresh VXN as the exact volatility input', () => {
  const now = new Date('2026-08-04T14:30:00.000Z')
  const freshVxn = { symbol: 'VXN' as const, value: 33, timestamp: '2026-08-03T20:00:00.000Z' }
  const quick = buildQuickView(asset('CONFIRMED', [
    buy('price', '价格进入超卖观察区'),
    buy('volatility', '波动率压力偏高'),
    buy('breadth', '宽度代理偏弱'),
  ]), metric, { VXN: freshVxn }, shared, rules, now)
  const volatility = quick.metrics.find(({ sector }) => sector === 'volatility')

  assert.equal(volatility?.value, 'VXN 33')
  assert.doesNotMatch(volatility?.value ?? '', /代理/)
})

test('quick copy names a confirmed buy direction consistently with the full analysis', () => {
  const quick = buildQuickView(asset('CONFIRMED', [
    buy('volatility', '波动率压力偏高'),
    buy('rotation', '风险行业相对强弱转强'),
    buy('crossAsset', '信用代理走强'),
  ]), metric, {}, shared, rules)

  assert.equal(quick.headline, '买方方向已确认')
  assert.match(quick.stage, /^已确认/)
  assert.ok(quick.caution.includes('当前规则尚未完成历史样本外验证'))
})

test('NORMAL quick copy expresses a slight directional bias symmetrically without escalating risk', () => {
  const neutralVotes = [
    neutral('volatility', '波动率正常'),
    neutral('breadth', '宽度中性'),
    neutral('rotation', '轮动中性'),
    neutral('crossAsset', '信用中性'),
    neutral('sentiment', '近期无重大事件'),
  ]
  const buyQuick = buildQuickView(asset('NORMAL', [
    buy('price', '买方证据轻微占优'),
    ...neutralVotes,
  ]), metric, {}, shared, rules)
  const sellQuick = buildQuickView({
    ...asset('NORMAL', [
      sell('price', '卖方证据轻微占优'),
      ...neutralVotes,
    ]),
    direction: 'SELL',
  }, metric, {}, shared, rules)

  assert.equal(buyQuick.headline, '买方略占优，市场仍属正常')
  assert.equal(sellQuick.headline, '卖方略占优，市场仍属正常')
  assert.match(buyQuick.stage, /^正常/)
  assert.match(sellQuick.stage, /^正常/)
  assert.equal(buyQuick.action, '维持常规定投')
  assert.equal(sellQuick.action, '维持常规定投')
  assert.doesNotMatch(sellQuick.headline, /风险正在增加/)
})

test('sentiment details disclose that Fear & Greed is not connected and cannot cast a vote', () => {
  const now = new Date('2026-08-03T14:30:00.000Z')
  const sentiment = buildDetails(metric, {}, shared, rules, now).sentiment
  const fearGreed = sentiment.find(({ metric: name }) => name === 'Fear & Greed')
  const sentimentVote = buildVotes(metric, {}, shared, rules, now).find(({ sector }) => sector === 'sentiment')

  assert.equal(fearGreed?.current, '未接入')
  assert.equal(fearGreed?.contribution, '不计票')
  assert.equal(sentimentVote?.direction, 'NEUTRAL')
})

test('dashboard prefers Massive volatility readings and falls back to FRED only when Massive fails', () => {
  const massiveReadings = [
    { symbol: 'VIX' as const, value: 16, previous: 15, timestamp: '2026-08-15T20:00:00.000Z' },
    { symbol: 'VXN' as const, value: 19, previous: 18, timestamp: '2026-08-15T20:00:00.000Z' },
  ]
  const fredReadings = [
    { symbol: 'VIX' as const, value: 26, previous: 25, timestamp: '2026-08-14T21:00:00.000Z' },
    { symbol: 'VXN' as const, value: 29, previous: 28, timestamp: '2026-08-14T21:00:00.000Z' },
  ]

  assert.deepEqual(resolveVolatilityIndices(
    { data: massiveReadings, status: { id: 'massive', label: 'Massive', ok: true, cadence: 'eod', message: 'ok' } },
    { data: fredReadings, status: { id: 'fred', label: 'FRED', ok: true, cadence: 'daily', message: 'ok' } },
  ), massiveReadings)

  assert.deepEqual(resolveVolatilityIndices(
    { status: { id: 'massive', label: 'Massive', ok: false, cadence: 'eod', message: 'HTTP 403' } },
    { data: fredReadings, status: { id: 'fred', label: 'FRED', ok: true, cadence: 'daily', message: 'ok' } },
  ), fredReadings)

  assert.deepEqual(resolveVolatilityIndices(
    { data: massiveReadings.slice(0, 1), status: { id: 'massive', label: 'Massive', ok: true, cadence: 'eod', message: 'partial' } },
    { data: fredReadings, status: { id: 'fred', label: 'FRED', ok: true, cadence: 'daily', message: 'ok' } },
  ), [massiveReadings[0], fredReadings[1]])

  assert.deepEqual(resolveVolatilityIndices(
    {
      data: massiveReadings.map((reading) => ({ ...reading, timestamp: '2026-07-31T20:00:00.000Z' })),
      status: { id: 'massive', label: 'Massive', ok: true, cadence: 'eod', message: 'stale' },
    },
    { data: fredReadings, status: { id: 'fred', label: 'FRED', ok: true, cadence: 'daily', message: 'ok' } },
    new Date('2026-08-17T14:30:00.000Z'),
  ), fredReadings)
})

test('a connected Fear & Greed reading is displayed as background context but never casts a vote', () => {
  const now = new Date('2026-08-17T14:30:00.000Z')
  const fearGreed = {
    value: 87,
    rating: 'extreme greed',
    timestamp: '2026-08-16T20:00:00.000Z',
  }
  const sentiment = buildDetails(metric, {}, shared, rules, now, fearGreed).sentiment
  const fearGreedRow = sentiment.find(({ metric: name }) => name === 'Fear & Greed')
  const sentimentVote = buildVotes(metric, {}, shared, rules, now).find(({ sector }) => sector === 'sentiment')

  assert.equal(fearGreedRow?.current, '87 · extreme greed')
  assert.equal(fearGreedRow?.contribution, '不计票')
  assert.match(fearGreedRow?.freshness ?? '', /CNN/)
  assert.equal(sentimentVote?.direction, 'NEUTRAL')
})

test('WATCH explains the remaining evidence needed for SETUP instead of presenting confirmation checks as current gaps', () => {
  const quickView = buildQuickView(asset('WATCH', [
    buy('price', '价格进入超卖观察区'),
    buy('breadth', '宽度代理偏弱'),
    neutral('volatility', '波动率正常'),
    neutral('rotation', '轮动中性'),
    neutral('crossAsset', '信用中性'),
    neutral('sentiment', '近期无重大事件'),
  ]), metric, {}, shared, rules)

  assert.deepEqual(quickView.missing, ['距进入 Setup 还缺 1 个同方向独立板块'])
  assert.ok(quickView.next.some((item) => item.includes('进入 Setup 后')))
  assert.ok(![...quickView.met, ...quickView.missing, ...quickView.next].some((item) => item.includes('持续站稳')))
})

test('WATCH with enough directional evidence reports the stage gate instead of claiming zero sectors are missing', () => {
  const quickView = buildQuickView(asset('WATCH', [
    buy('price', '价格进入超卖观察区'),
    buy('breadth', '宽度代理偏弱'),
    buy('crossAsset', '信用代理走强'),
    neutral('volatility', '波动率正常'),
    neutral('rotation', '轮动中性'),
    neutral('sentiment', '近期无重大事件'),
  ]), metric, {}, shared, rules)

  assert.deepEqual(quickView.missing, ['同方向板块已达到 Setup 数量门槛，等待状态门槛完成评估'])
  assert.ok(!quickView.missing.some((item) => item.includes('还缺 0 个')))
})

test('SETUP dynamically reports which snapshot confirmation checks are met and missing', () => {
  const quickView = buildQuickView(asset('SETUP', [
    buy('price', '价格进入超卖观察区'),
    buy('volatility', '波动率压力偏高'),
    buy('crossAsset', '信用代理走强'),
    neutral('breadth', '宽度中性'),
    neutral('rotation', '轮动中性'),
    neutral('sentiment', '近期无重大事件'),
  ], 1), metric, {}, shared, rules)

  assert.ok(quickView.met.includes('价格高于当日 VWAP'))
  assert.deepEqual(quickView.missing, [
    '还需 1 项确认条件（以下任一：波动率买方压力尚未缓和 / 市场宽度或行业轮动尚未较 Setup 时改善）',
  ])
  assert.ok(![...quickView.met, ...quickView.missing].some((item) => item.includes('持续站稳')))
})

test('SETUP states how many alternatives are required when more than one confirmation is still missing', () => {
  const quickView = buildQuickView(asset('SETUP', [
    buy('price', '价格进入超卖观察区'),
    buy('volatility', '波动率压力偏高'),
    buy('crossAsset', '信用代理走强'),
    neutral('breadth', '宽度中性'),
    neutral('rotation', '轮动中性'),
    neutral('sentiment', '近期无重大事件'),
  ]), { ...metric, vwapDistance: -0.1 }, {}, shared, rules)

  assert.deepEqual(quickView.missing, [
    '还需 2 项确认条件（以下任选 2 项：价格尚未高于当日 VWAP / 波动率买方压力尚未缓和 / 市场宽度或行业轮动尚未较 Setup 时改善）',
  ])
})

test('SETUP does not report a false gap once the required number of confirmation checks is met', () => {
  const quickView = buildQuickView(asset('SETUP', [
    buy('price', '价格进入超卖观察区'),
    neutral('volatility', '波动率压力已缓和'),
    buy('crossAsset', '信用代理走强'),
    neutral('breadth', '宽度中性'),
    neutral('rotation', '轮动中性'),
    buy('sentiment', '测试用第三项方向证据'),
  ], 2, [
    { id: 'VWAP', met: true },
    { id: 'VOLATILITY_RELIEF', met: true },
    { id: 'ROTATION_OR_BREADTH', met: false },
  ]), metric, {}, shared, rules)

  assert.deepEqual(quickView.missing, [])
  assert.ok(quickView.met.includes('价格高于当日 VWAP'))
  assert.ok(quickView.met.includes('波动率买方压力已缓和'))
})
