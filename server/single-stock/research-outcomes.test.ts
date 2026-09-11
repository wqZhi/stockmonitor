import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import { resolveForwardOutcomes } from './research-outcomes.ts'

function sessionsAfter(date: string, count: number): string[] {
  const cursor = new Date(`${date}T12:00:00.000Z`)
  const values: string[] = []
  while (values.length < count) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    const value = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(value)) values.push(value)
  }
  return values
}

function bar(date: string, close: number): MarketBar {
  return { timestamp: `${date}T20:15:00.000Z`, open: close, high: close, low: close, close, volume: 1_000 }
}

test('resolves exactly the 5th and 20th subsequent aligned completed NYSE sessions', () => {
  const dates = sessionsAfter('2026-08-14', 20)
  const stockBars = dates.map((date, index) => bar(date, 100 + index + 1))
  const spyBars = dates.map((date, index) => bar(date, 200 + (index + 1) * 2))
  const result = resolveForwardOutcomes({
    observedSessionDate: '2026-08-14', observedStockClose: 100, observedSpyClose: 200,
    stockBars, spyBars, now: new Date('2026-09-15T22:00:00.000Z'),
  })
  assert.deepEqual(result.map((entry) => ({
    horizon: entry.horizon, targetSessionDate: entry.targetSessionDate,
    stockReturnPct: entry.stockReturnPct, spyReturnPct: entry.spyReturnPct, excessReturnPct: entry.excessReturnPct,
  })), [
    { horizon: 5, targetSessionDate: dates[4], stockReturnPct: 5, spyReturnPct: 5, excessReturnPct: 0 },
    { horizon: 20, targetSessionDate: dates[19], stockReturnPct: 20, spyReturnPct: 20, excessReturnPct: 0 },
  ])
})

test('does not guess outcomes when an aligned session or completed close is missing', () => {
  const dates = sessionsAfter('2026-08-14', 20)
  const stockBars = dates.map((date, index) => bar(date, 101 + index))
  const spyBars = dates.filter((_, index) => index !== 4).map((date, index) => bar(date, 201 + index))
  const unresolved = resolveForwardOutcomes({
    observedSessionDate: '2026-08-14', observedStockClose: 100, observedSpyClose: 200,
    stockBars, spyBars, now: new Date('2026-09-15T22:00:00.000Z'),
  })
  assert.deepEqual(unresolved, [])
})

test('ignores weekends and current incomplete daily bars', () => {
  const dates = sessionsAfter('2026-08-14', 5)
  const extraWeekend = bar('2026-08-15', 999)
  const stockBars = [extraWeekend, ...dates.map((date, index) => bar(date, 101 + index))]
  const spyBars = [extraWeekend, ...dates.map((date, index) => bar(date, 202 + index * 2))]
  const beforeFifthClose = resolveForwardOutcomes({
    observedSessionDate: '2026-08-14', observedStockClose: 100, observedSpyClose: 200,
    stockBars, spyBars, now: new Date(`${dates[4]}T18:00:00.000Z`),
  })
  assert.deepEqual(beforeFifthClose, [])
})
