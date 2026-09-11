import assert from 'node:assert/strict'
import test from 'node:test'

import { buildWatchlistQuotes } from './watchlist-quotes.ts'

test('builds honest delayed quotes from the latest two bars without mutating provider data', () => {
  const bars = {
    IWM: [
      { timestamp: '2026-08-14T19:50:00.000Z', open: 240, high: 241, low: 239, close: 240, volume: 100 },
      { timestamp: '2026-08-14T19:55:00.000Z', open: 240, high: 243, low: 240, close: 242, volume: 120 },
    ],
  }
  const result = buildWatchlistQuotes(bars, new Date('2026-08-14T20:10:00.000Z'))

  assert.deepEqual(result.IWM, {
    price: 242, changePct: 0.83, marketDataAt: '2026-08-14T19:55:00.000Z', cadence: 'delayed-15m', stale: false,
  })
  assert.equal(bars.IWM.length, 2)
})

test('omits malformed or insufficient series and marks old data stale', () => {
  const result = buildWatchlistQuotes({
    OLD: [
      { timestamp: '2026-08-14T18:00:00.000Z', open: 10, high: 10, low: 10, close: 10, volume: 1 },
      { timestamp: '2026-08-14T18:05:00.000Z', open: 10, high: 10, low: 10, close: 10, volume: 1 },
    ],
    ONE: [{ timestamp: '2026-08-14T20:00:00.000Z', open: 10, high: 10, low: 10, close: 10, volume: 1 }],
  }, new Date('2026-08-14T20:10:00.000Z'))

  assert.equal(result.OLD?.stale, true)
  assert.equal(result.ONE, undefined)
})
