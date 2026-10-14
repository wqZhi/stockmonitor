import assert from 'node:assert/strict'
import test from 'node:test'

import { currentDrawdown, drawdownHistory, mixStats, monthlyReturns, normalizeWeights, type DailyClose } from './mix.ts'

function daily(prices: readonly number[], start = '2020-01-01'): DailyClose[] {
  return prices.map((close, index) => ({ date: new Date(Date.parse(start) + index * 86_400_000).toISOString().slice(0, 10), close }))
}

test('monthly returns are month-end to month-end', () => {
  const rows = monthlyReturns([
    { date: '2020-01-15', close: 90 }, { date: '2020-01-31', close: 100 },
    { date: '2020-02-28', close: 110 }, { date: '2020-03-31', close: 99 },
  ])
  assert.deepEqual(rows.map((row) => row.month), ['2020-02', '2020-03'])
  assert.ok(Math.abs(rows[0].ret - 0.1) < 1e-12)
})

test('mix stats: drawdown, worst 12 months, time underwater, and DCA multiple', () => {
  const months = (rets: number[]) => rets.map((ret, index) => ({ month: `20${String(10 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}`, ret }))
  const crash = [...Array(6).fill(0.01), -0.5, ...Array(17).fill(0.05)]
  const stats = mixStats({ SPY: months(crash), QQQ: months(Array(24).fill(0)) }, { SPY: 50, QQQ: 50 })!
  assert.equal(stats.maxDrawdownPct, -25)
  assert.equal(stats.months, 24)
  assert.ok(stats.longestUnderwaterMonths > 0)
  assert.ok(stats.worst12mPct < 0)
})

test('mix stats refuses a weight on a symbol with no data instead of substituting', () => {
  const rows = Array.from({ length: 24 }, (_, index) => ({ month: `2010-${String((index % 12) + 1).padStart(2, '0')}-${index}`, ret: 0.01 }))
  assert.equal(mixStats({ SPY: rows }, { SPY: 50, SMH: 50 }), undefined)
  assert.notEqual(mixStats({ SPY: rows }, { SPY: 100, SMH: 0 }), undefined)
})

test('current drawdown is measured from the highest close', () => {
  const now = currentDrawdown(daily([100, 120, 90, 96]))
  assert.equal(now.high, 120)
  assert.equal(now.pct, -20)
})

test('each decline counts once per depth, and a new high starts a new episode', () => {
  const path = [100, 85, 80, 85, 75, 100, 101, 88, ...Array(300).fill(95)]
  const history = drawdownHistory(daily(path))
  const ten = history.find((row) => row.thresholdPct === 10)!
  const twenty = history.find((row) => row.thresholdPct === 20)!
  assert.equal(ten.episodes, 2)
  assert.equal(twenty.episodes, 1)
  assert.equal(ten.horizons[0].samples, 2)
  assert.equal(ten.horizons[1].samples, 0, 'three-year horizon not yet reached')
  assert.equal(ten.horizons[1].meanPct, null)
})

test('weights must be three known symbols, whole numbers, summing to 100', () => {
  assert.deepEqual(normalizeWeights({ SPY: 60, QQQ: 40 }), { SPY: 60, QQQ: 40, SMH: 0 })
  assert.throws(() => normalizeWeights({ SPY: 60, QQQ: 30 }), /合计/)
  assert.throws(() => normalizeWeights({ TSLA: 100 }), /不支持/)
  assert.throws(() => normalizeWeights({ SPY: 50.5, QQQ: 49.5 }), /整数/)
})
