import assert from 'node:assert/strict'
import test from 'node:test'

import { findPriceLevels } from './price-levels.ts'
import type { MarketBar } from '../providers/types.ts'

function bar(day: number, low: number, high: number): MarketBar {
  return {
    timestamp: `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    open: (low + high) / 2,
    high,
    low,
    close: (low + high) / 2,
    volume: 1_000,
  }
}

/** Flat band with a dip at `day`, so that day is the only pivot low in its window. */
function seriesWithDips(dips: ReadonlyMap<number, number>, length: number, base = 100): MarketBar[] {
  return Array.from({ length }, (_, index) => {
    const day = index + 1
    const low = dips.get(day)
    return low === undefined ? bar(day, base, base + 1) : bar(day, low, base + 1)
  })
}

test('returns nothing when there are fewer bars than one full pivot window', () => {
  const bars = seriesWithDips(new Map(), 10)
  assert.deepEqual(findPriceLevels(bars, 100, { pivotWindow: 5 }), {})
})

test('rejects a non-finite or non-positive spot instead of inventing levels', () => {
  const bars = seriesWithDips(new Map([[10, 90]]), 25)
  assert.deepEqual(findPriceLevels(bars, Number.NaN), {})
  assert.deepEqual(findPriceLevels(bars, 0), {})
})

test('finds the swing low below spot as support and reports its distance', () => {
  const bars = seriesWithDips(new Map([[12, 90]]), 25)
  const levels = findPriceLevels(bars, 100, { pivotWindow: 5 })
  assert.equal(levels.support?.price, 90)
  assert.equal(levels.support?.touches, 1)
  assert.equal(levels.support?.lastTouchedAt, '2026-01-12T00:00:00.000Z')
  assert.ok(levels.support !== undefined && levels.support.distancePct < 0)
})

test('prefers the level with more touches over the merely closer one', () => {
  // 90 is hit three times inside the cluster band; 96 only once but sits nearer spot.
  const bars = seriesWithDips(new Map([[8, 90], [20, 90.2], [32, 89.9], [44, 96]]), 55)
  const levels = findPriceLevels(bars, 100, { pivotWindow: 5, clusterBand: 0.0075 })
  assert.equal(levels.support?.touches, 3)
  assert.ok(levels.support !== undefined && Math.abs(levels.support.price - 90) < 0.5)
})

test('a symbol at its lookback high has no resistance rather than a made-up one', () => {
  const bars = seriesWithDips(new Map([[12, 90]]), 25)
  const levels = findPriceLevels(bars, 500, { pivotWindow: 5 })
  assert.equal(levels.resistance, undefined)
  // The flat 100 shelf is touched far more often than the lone 90 dip, so it wins.
  assert.equal(levels.support?.price, 100)
})

test('scans only the trailing lookback window', () => {
  const old = seriesWithDips(new Map([[6, 50]]), 20)
  const recent = seriesWithDips(new Map([[12, 90]]), 25)
  const levels = findPriceLevels([...old, ...recent], 100, { pivotWindow: 5, lookbackBars: 25 })
  assert.equal(levels.support?.price, 90)
})
