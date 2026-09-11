import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { buildChartRanges, selectLatestRegularSession } from './dashboard-charts.ts'
import { buildLeverageCard, calculateAssetMetrics } from './dashboard-service.ts'

function bar(timestamp: string, close: number): MarketBar {
  return {
    timestamp,
    open: close - 0.4,
    high: close + 0.6,
    low: close - 0.8,
    close,
    volume: 1_000,
    vwap: close - 0.1,
  }
}

test('selects the latest completed regular session and excludes premarket and after-hours bars', () => {
  const bars = [
    bar('2026-07-31T13:30:00.000Z', 687.94), // 09:30 ET
    bar('2026-07-31T19:55:00.000Z', 686.97), // 15:55 ET
    bar('2026-07-31T23:55:00.000Z', 684.47), // 19:55 ET
    bar('2026-08-03T12:00:00.000Z', 685.10), // 08:00 ET next session
  ]

  assert.deepEqual(
    selectLatestRegularSession(bars).map(({ timestamp }) => timestamp),
    ['2026-07-31T13:30:00.000Z', '2026-07-31T19:55:00.000Z'],
  )
})

test('uses the official early close instead of treating 13:00 ET as regular trading', () => {
  const bars = [
    bar('2026-11-27T14:30:00.000Z', 100), // 09:30 ET
    bar('2026-11-27T17:55:00.000Z', 101), // 12:55 ET
    bar('2026-11-27T18:00:00.000Z', 99), // 13:00 ET, first extended-hours bar
  ]

  assert.equal(selectLatestRegularSession(bars).at(-1)?.close, 101)
})

test('builds genuinely different 1D, 5D, 1M, and 6M chart ranges', () => {
  const daily = Array.from({ length: 140 }, (_, index) =>
    bar(new Date(Date.UTC(2026, 0, index + 1, 21)).toISOString(), 500 + index),
  )
  const intraday = [
    bar('2026-07-31T13:30:00.000Z', 686),
    bar('2026-07-31T19:55:00.000Z', 687),
    bar('2026-07-31T23:55:00.000Z', 684),
  ]

  const ranges = buildChartRanges(daily, intraday)

  assert.equal(ranges['1D'].length, 2)
  assert.equal(ranges['5D'].length, 5)
  assert.equal(ranges['1M'].length, 22)
  assert.equal(ranges['3M'].length, 63)
  assert.equal(ranges['6M'].length, 126)
  assert.equal(ranges['1D'].at(-1)?.close, 687)
  assert.notEqual(ranges['1D'][0]?.timestamp, ranges['5D'][0]?.timestamp)
  assert.ok(ranges['1M'].some((point) => point.volatility !== undefined))
  assert.ok(ranges['6M'].some((point) => point.volatility !== undefined))
})

test('marks the current daily bar partial before its session completes and omits its volatility', () => {
  const daily = Array.from({ length: 22 }, (_, index) =>
    bar(new Date(Date.UTC(2026, 6, 13 + index, 20)).toISOString(), 500 + index),
  )
  daily[daily.length - 1] = bar('2026-08-11T17:40:00.000Z', 571.38)

  const beforeClose = buildChartRanges(daily, [], new Date('2026-08-11T17:44:00.000Z'))['1M']
  const afterCompleteBar = buildChartRanges(daily, [], new Date('2026-08-11T19:55:00.000Z'))['1M']

  assert.equal(beforeClose.at(-1)?.partial, true)
  assert.equal(beforeClose.at(-1)?.volatility, undefined)
  assert.equal(afterCompleteBar.at(-1)?.partial, undefined)
  assert.notEqual(afterCompleteBar.at(-1)?.volatility, undefined)
})

test('uses the official early-close completion time for partial daily bars', () => {
  const daily = Array.from({ length: 21 }, (_, index) =>
    bar(new Date(Date.UTC(2026, 10, index + 1, 21)).toISOString(), 100 + index),
  )
  daily.push(bar('2026-11-27T17:30:00.000Z', 122))

  assert.equal(
    buildChartRanges(daily, [], new Date('2026-11-27T17:40:00.000Z'))['1M'].at(-1)?.partial,
    true,
  )
  assert.equal(
    buildChartRanges(daily, [], new Date('2026-11-27T17:55:00.000Z'))['1M'].at(-1)?.partial,
    undefined,
  )
})

test('does not draw a synthetic VWAP line when the provider omits VWAP', () => {
  const first = { ...bar('2026-07-31T13:30:00.000Z', 686), vwap: undefined }
  const second = { ...bar('2026-07-31T13:35:00.000Z', 687), vwap: undefined }
  assert.ok(buildChartRanges([], [first, second])['1D'].every((point) => point.vwap === undefined))
})

test('asset metrics use the same regular-session close as the chart and never fall back to daily', () => {
  const daily = { QQQ: [bar('2026-07-30T20:00:00.000Z', 680), bar('2026-07-31T20:00:00.000Z', 687)] }
  const intraday = { QQQ: [
    bar('2026-07-31T13:30:00.000Z', 687.94),
    bar('2026-07-31T19:55:00.000Z', 686.97),
    bar('2026-07-31T23:55:00.000Z', 684.47),
  ] }
  const metric = calculateAssetMetrics('QQQ', daily, intraday)
  const chart = buildChartRanges(daily.QQQ, intraday.QQQ)['1D']

  assert.equal(metric.price, 686.97)
  assert.equal(metric.timestamp, chart.at(-1)?.timestamp)
  assert.equal(metric.price, chart.at(-1)?.close)
  assert.equal(metric.change, 1.03)
  assert.throws(
    () => calculateAssetMetrics('SPY', { SPY: daily.QQQ }, { SPY: [] }),
    /SPY.*5 分钟常规时段行情/,
  )
})

test('asset card change compares the displayed intraday price with the prior session close', () => {
  const daily = { QQQ: [
    bar('2026-07-29T20:00:00.000Z', 670),
    bar('2026-07-30T20:00:00.000Z', 680),
    bar('2026-07-31T20:00:00.000Z', 700),
  ] }
  const intraday = { QQQ: [bar('2026-07-31T19:55:00.000Z', 686.8)] }

  assert.equal(calculateAssetMetrics('QQQ', daily, intraday).change, 1)
})

test('asset metrics expose unavailable change instead of inventing zero without a prior close', () => {
  assert.equal(calculateAssetMetrics('QQQ', { QQQ: [] }, {
    QQQ: [bar('2026-07-31T19:55:00.000Z', 686.8)],
  }).change, undefined)
})

test('asset metrics exclude an in-progress daily bar from close-based indicators', () => {
  const completed = Array.from({ length: 21 }, (_, index) =>
    bar(new Date(Date.UTC(2026, 6, index + 1, 20)).toISOString(), 500 + index),
  )
  const partial = bar('2026-08-11T17:40:00.000Z', 999)
  const intraday = { QQQ: [bar('2026-08-11T17:40:00.000Z', 571)] }
  const asOf = new Date('2026-08-11T17:44:00.000Z')

  const expected = calculateAssetMetrics('QQQ', { QQQ: completed }, intraday, asOf)
  const actual = calculateAssetMetrics('QQQ', { QQQ: [...completed, partial] }, intraday, asOf)

  assert.equal(actual.realizedVolatility, expected.realizedVolatility)
  assert.equal(actual.rsi6, expected.rsi6)
  assert.equal(actual.return5, expected.return5)
})

test('leveraged execution cards also exclude after-hours prices', () => {
  const daily = { TQQQ: [bar('2026-07-30T20:00:00.000Z', 60), bar('2026-07-31T20:00:00.000Z', 64)] }
  const intraday = { TQQQ: [
    bar('2026-07-31T19:55:00.000Z', 64.62),
    bar('2026-07-31T23:55:00.000Z', 62.10),
  ] }
  const metric = calculateAssetMetrics('QQQ', { QQQ: daily.TQQQ }, { QQQ: intraday.TQQQ })
  const metrics = { SPY: metric, QQQ: metric, SMH: metric }

  const card = buildLeverageCard('TQQQ', metrics, daily, intraday)
  assert.equal(card?.price, '64.62')
  assert.equal(card?.change, '+7.7%')
})
