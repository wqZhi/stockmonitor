import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import { buildSingleStockAnalysis, expectedLatestNyseDailyDate } from './analysis.ts'

function openDates(count: number): readonly string[] {
  const dates: string[] = []
  const cursor = new Date('2026-06-01T12:00:00.000Z')
  while (dates.length < count) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

function bar(date: string, close: number, volume: number): MarketBar {
  return { timestamp: `${date}T12:00:00.000Z`, open: close - 1, high: close + 1, low: close - 2, close, volume }
}

test('computes a 20-session observation from 21 completed sessions aligned with SPY', () => {
  const dates = openDates(22)
  const stock = dates.map((date, index) => bar(date, 100 + index, index === 21 ? 4_000 : 2_000))
  const spy = dates.map((date, index) => bar(date, 200 + index, 1_000))
  const result = buildSingleStockAnalysis(stock, spy, new Date('2026-07-02T14:00:00.000Z'))

  assert.equal(result.capabilityCoverage, 'PARTIAL')
  assert.equal(result.observation.alignedSessions, 21)
  assert.equal(result.observation.latestClose, 121)
  assert.equal(result.observation.dailyChangePct, 0.83)
  assert.equal(result.observation.return20dPct, 19.8)
  assert.equal(result.observation.relativeVolume20d, 2)
  assert.equal(result.observation.spyReturn20dPct, 9.95)
  assert.equal(result.observation.relativeStrength20dPct, 9.85)
  assert.ok(result.observation.realizedVolatility20dPct > 0)
  assert.equal(result.marketDataAt, '2026-07-01T12:00:00.000Z')
})

test('aligns sessions by New York date, excludes the current session, and downgrades insufficient history', () => {
  const dates = openDates(22)
  const stock = dates.slice(0, 21).map((date, index) => bar(date, 100 + index, 1_000))
  const spy = dates.slice(1).map((date, index) => bar(date, 200 + index, 1_000))
  const result = buildSingleStockAnalysis(stock, spy, new Date('2026-07-02T14:00:00.000Z'))

  assert.deepEqual(result, {
    capabilityCoverage: 'QUOTE_ONLY',
    marketDataAt: '2026-06-30T12:00:00.000Z',
    quote: { latestClose: 120, dailyChangePct: 0.84 },
    reason: '至少需要 21 个已完成且与 SPY 对齐的交易日，当前样本不足',
  })
})

test('expected daily date respects regular and early closes, provider delay, weekends, and holidays', () => {
  assert.equal(expectedLatestNyseDailyDate(new Date('2026-07-06T20:10:00Z')), '2026-07-02')
  assert.equal(expectedLatestNyseDailyDate(new Date('2026-07-06T20:16:00Z')), '2026-07-06')
  assert.equal(expectedLatestNyseDailyDate(new Date('2026-11-27T18:10:00Z')), '2026-11-25')
  assert.equal(expectedLatestNyseDailyDate(new Date('2026-11-27T18:16:00Z')), '2026-11-27')
  assert.equal(expectedLatestNyseDailyDate(new Date('2026-11-28T18:00:00Z')), '2026-11-27')
  assert.equal(expectedLatestNyseDailyDate(new Date('2026-11-26T18:00:00Z')), '2026-11-25')
})

test('QUOTE_ONLY does not fabricate a zero daily change from only one valid stock bar', () => {
  const result = buildSingleStockAnalysis(
    [bar('2026-06-01', 100, 1_000)], [bar('2026-06-01', 200, 1_000)], new Date('2026-06-02T14:00:00Z'),
  )
  assert.equal(result.capabilityCoverage, 'QUOTE_ONLY')
  assert.equal(result.quote, null)
})

test('ignores impossible weekend bars and rejects when no valid NYSE session remains', () => {
  assert.throws(() => buildSingleStockAnalysis([bar('2026-06-07', 10, 100)], [bar('2026-06-07', 10, 100)], new Date('2026-06-08T12:00:00Z')), /有效/)
})

test('rejects zero-volume daily bars before computing relative volume', () => {
  const dates = openDates(21)
  const stock = dates.map((date, index) => bar(date, 100 + index, 0))
  const spy = dates.map((date, index) => bar(date, 200 + index, 1_000))

  assert.throws(
    () => buildSingleStockAnalysis(stock, spy, new Date('2026-07-01T20:30:00.000Z')),
    /有效/,
  )
})
