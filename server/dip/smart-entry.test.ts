import assert from 'node:assert/strict'
import test from 'node:test'

import { ExpandingRank, entryScores, scoreBuckets, simulateSmartEntry, xirr, type EntryBar } from './smart-entry.ts'

function bars(prices: readonly number[]): EntryBar[] {
  return prices.map((close, index) => ({
    date: new Date(Date.UTC(2020, 0, 1) + index * 86_400_000).toISOString().slice(0, 10),
    open: close,
    close,
  }))
}

test('expanding rank only compares against the past', () => {
  const rank = new ExpandingRank()
  assert.equal(rank.rank(5), 0.5, 'no history is neutral')
  for (const value of [1, 2, 3, 4]) rank.add(value)
  assert.equal(rank.rank(3), 0.5)
  assert.equal(rank.rank(10), 1)
})

test('a score of 100 every day invests everything on arrival: identical to DCA', () => {
  const series = bars(Array.from({ length: 200 }, (_, index) => 100 + Math.sin(index / 5) * 10))
  const result = simulateSmartEntry(series, series.map(() => 100))
  assert.equal(result.smartWealth, result.dcaWealth)
  assert.equal(result.averageWaitDays, 0)
})

test('a score of 0 every day buys 30% on arrival and is forced in after 30 days', () => {
  const series = bars(Array.from({ length: 200 }, () => 100))
  const result = simulateSmartEntry(series, series.map(() => 0))
  assert.ok(result.averageWaitDays >= 20 && result.averageWaitDays <= 30, `wait ${result.averageWaitDays}`)
  assert.ok(result.averageCash > 0)
})

test('the score of day i trades at the open of day i+1, never the same bar', () => {
  // 第 31 天开盘大跌、当天收盘恢复。只有「第 30 天收盘时」给出高分，才可能在第 31 天开盘买到低价。
  const series = bars(Array.from({ length: 62 }, () => 100)).map((bar, index) => index === 31 ? { ...bar, open: 50 } : bar)
  const lowOnDay31 = series.map((_, index) => (index === 31 ? 100 : 0))
  const highOnDay30 = series.map((_, index) => (index === 30 ? 100 : 0))
  const sameBar = simulateSmartEntry(series, lowOnDay31)
  const nextBar = simulateSmartEntry(series, highOnDay30)
  assert.ok(nextBar.smartWealth > sameBar.smartWealth)
})

test('scores need a year of feature history before they exist', () => {
  const scores = entryScores(bars(Array.from({ length: 600 }, (_, index) => 100 + index)))
  assert.equal(scores.findIndex((score) => score !== undefined), 200 + 252)
  const uptrend = scores.at(-1)!
  assert.equal(uptrend.trend, 25, 'steady uptrend keeps the trend intact')
  assert.equal(uptrend.volatility, 7.5, 'missing VIX is neutral, not zero')
})

test('score buckets report forward returns from the next open', () => {
  const series = bars(Array.from({ length: 60 }, (_, index) => 100 + index))
  const result = scoreBuckets(series, series.map((_, index) => (index % 2 === 0 ? 95 : 10)))
  assert.equal(result.buckets.find((bucket) => bucket.label === '90+')!.samples, 20)
  assert.equal(result.buckets.find((bucket) => bucket.label === '60–70')!.meanForward20Pct, null)
})

test('xirr of a flat $1,000 → $1,100 after one year is 10%', () => {
  assert.equal(xirr([{ date: '2020-01-01', amount: -1_000 }, { date: '2020-12-31', amount: 1_100 }]), 10)
})
