import assert from 'node:assert/strict'
import test from 'node:test'

import {
  averageVolume,
  calculateRsi,
  calculateSessionVwap,
  drawdown,
  intradaySessionHighDrawdown,
  percentReturn,
  percentileRank,
  freshnessState,
  realizedVolatilityPercent,
  rollingRealizedVolSeries,
  simpleMovingAverage,
  trackingDeviation,
} from './metrics'

test('calculates percentage return without mutating prices', () => {
  const prices = [100, 102, 105]

  assert.equal(percentReturn(prices, 2), 5)
  assert.deepEqual(prices, [100, 102, 105])
})

test('calculates volume-weighted session VWAP', () => {
  const bars = [
    { close: 100, volume: 10, vwap: 99.5 },
    { close: 104, volume: 30, vwap: 103.5 },
  ]

  assert.equal(calculateSessionVwap(bars), 102.5)
})

test('does not invent VWAP from close prices when the provider omits VWAP', () => {
  assert.equal(calculateSessionVwap([
    { close: 100, volume: 10 },
    { close: 104, volume: 30 },
  ]), undefined)
  assert.equal(calculateSessionVwap([
    { close: 100, volume: 10 },
    { close: 104, volume: 30, vwap: 103.5 },
  ]), undefined)
})

test('calculates Wilder RSI and handles one-sided movement', () => {
  assert.equal(calculateRsi([1, 2, 3, 4, 5, 6, 7], 6), 100)
  assert.equal(calculateRsi([7, 6, 5, 4, 3, 2, 1], 6), 0)
})

test('classifies provider timestamps by declared cadence', () => {
  const now = new Date('2026-07-30T18:00:00.000Z')

  assert.equal(freshnessState('2026-07-30T17:44:00.000Z', 15, now), 'fresh')
  assert.equal(freshnessState('2026-07-30T17:20:00.000Z', 15, now), 'stale')
  assert.equal(freshnessState(undefined, 15, now), 'unavailable')
})

test('uses the latest expected NYSE update outside the session instead of wall-clock age', () => {
  assert.equal(
    freshnessState('2026-07-31T19:55:00.000Z', 15, new Date('2026-08-02T18:00:00.000Z')),
    'fresh',
  )
  assert.equal(
    freshnessState('2026-07-30T19:55:00.000Z', 15, new Date('2026-08-02T18:00:00.000Z')),
    'stale',
  )
  assert.equal(
    freshnessState('2026-07-31T19:55:00.000Z', 15, new Date('2026-08-03T14:30:00.000Z')),
    'stale',
  )
  assert.equal(
    freshnessState('2026-07-31T19:55:00.000Z', 15, new Date('2026-08-03T13:40:00.000Z')),
    'fresh',
  )
  assert.equal(
    freshnessState('2026-07-31T19:55:00.000Z', 24 * 60, new Date('2026-08-03T14:30:00.000Z')),
    'fresh',
  )
  assert.equal(
    freshnessState('2026-07-31T19:55:00.000Z', 24 * 60, new Date('2026-08-04T14:30:00.000Z')),
    'stale',
  )
})

test('calculates drawdown and realized volatility from immutable windows', () => {
  const prices = Array.from({ length: 22 }, (_, index) => 100 + index + (index % 2))

  assert.equal(drawdown([100, 110, 99], 3), -10)
  assert.ok((realizedVolatilityPercent(prices) ?? 0) > 0)
  assert.equal(realizedVolatilityPercent([100, 101], 20), undefined)
  assert.equal(percentReturn([100], 1), undefined)
  assert.equal(calculateSessionVwap([]), undefined)
})

test('averages volume over the window before the most recent (possibly partial) bar', () => {
  const bars = [
    { volume: 100 }, { volume: 200 }, { volume: 300 },
    { volume: 999 }, // today's partial bar — must be excluded from the baseline
  ]

  assert.equal(averageVolume(bars, 3), 200)
  assert.equal(averageVolume([{ volume: 50 }], 3), undefined)
})

test('computes intraday drawdown from the session high, not the closing price alone', () => {
  const bars = [
    { high: 100, close: 98 },
    { high: 105, close: 104 },
    { high: 103, close: 101 },
  ]

  assert.equal(intradaySessionHighDrawdown(bars), Math.round(((101 / 105) - 1) * 10000) / 100)
  assert.equal(intradaySessionHighDrawdown([]), undefined)
})

test('flags tracking deviation as the gap between actual and target-multiple return', () => {
  assert.equal(trackingDeviation(9, 3, 3), 0)
  assert.equal(trackingDeviation(7.5, 3, 3), -1.5)
  assert.equal(trackingDeviation(-8, 3, -3), 1)
  assert.equal(trackingDeviation(undefined, 3, 3), undefined)
})

test('computes a simple moving average over the trailing window only', () => {
  assert.equal(simpleMovingAverage([1, 2, 3, 4, 5], 3), 4)
  assert.equal(simpleMovingAverage([1, 2], 3), undefined)
})

test('builds a rolling realized-vol series with one entry per computable day', () => {
  const closes = Array.from({ length: 30 }, (_, index) => 100 + (index % 2))
  const series = rollingRealizedVolSeries(closes, 20)

  assert.equal(series.length, 10)
  assert.ok(series.every((value) => value >= 0))
})

test('ranks a value within a series as a percentile', () => {
  assert.equal(percentileRank([1, 2, 3, 4, 5], 3), 60)
  assert.equal(percentileRank([1, 2, 3, 4, 5], 5), 100)
  assert.equal(percentileRank([1, 2, 3, 4, 5], 0), 0)
  assert.equal(percentileRank([], 3), undefined)
})

test('a completely flat window has no RSI rather than a maximum reading', () => {
  assert.equal(calculateRsi([100, 100, 100, 100, 100, 100, 100], 6), undefined,
    '零波动是无信息；返回 100 会让价格板块把"完全不动"读成过热并投出卖票')
  assert.equal(calculateRsi([100, 101, 102, 103, 104, 105, 106], 6), 100, '只涨不跌仍是 100')
  assert.equal(calculateRsi([106, 105, 104, 103, 102, 101, 100], 6), 0, '只跌不涨仍是 0')
})
