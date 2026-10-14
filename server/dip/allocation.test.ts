import assert from 'node:assert/strict'
import test from 'node:test'

import {
  INDUSTRY_COUNT, marketTrendPositive, parseFrenchMonthly, randomSignals, simulateAllocation, topIndustries, type MonthlyData,
} from './allocation.ts'

function data(months: number, industry: (t: number, i: number) => number, market: (t: number) => number, rf = 0.001): MonthlyData {
  return {
    months: Array.from({ length: months }, (_, t) => `${2000 + Math.floor(t / 12)}${String((t % 12) + 1).padStart(2, '0')}`),
    industries: Array.from({ length: months }, (_, t) => Array.from({ length: INDUSTRY_COUNT }, (_, i) => industry(t, i))),
    market: Array.from({ length: months }, (_, t) => market(t)),
    riskFree: Array.from({ length: months }, () => rf),
  }
}

test('12-1 momentum ignores the most recent month', () => {
  // 行业 9 只在 t−1 月暴涨；行业 0–2 在之前 11 个月领先。
  const d = data(24, (t, i) => (t === 22 && i === 9 ? 0.5 : i < 3 ? 0.02 : 0), () => 0.01)
  assert.deepEqual(topIndustries(d, 23).sort(), [0, 1, 2])
})

test('trend signal uses only months before t', () => {
  const d = data(24, () => 0, (t) => (t < 12 ? -0.02 : t === 12 ? 0.5 : 0))
  assert.equal(marketTrendPositive(d, 12), false, 'month 12 itself must not be visible')
  assert.equal(marketTrendPositive(d, 13), true)
})

test('market DCA terminal wealth compounds every contribution net of the 0.1% cost', () => {
  const d = data(24, () => 0, () => 0.01)
  const result = simulateAllocation(d, 'MKT', 12, 14)
  assert.equal(result.contributed, 2_000)
  assert.equal(result.terminalWealth, Math.round(((999 * 1.01) + 999) * 1.01))
})

test('TSMOM sits in bills after a falling year and earns the risk-free rate', () => {
  const d = data(24, () => 0, (t) => (t < 12 ? -0.02 : -0.05), 0.002)
  const result = simulateAllocation(d, 'TSMOM', 12, 13)
  assert.ok(Math.abs(result.monthlyReturns[0] - (0.002 - 0.001)) < 1e-12)
})

test('random signals are reproducible and keep the real in-market share', () => {
  const d = data(60, (t, i) => Math.sin(t + i) / 50, (t) => Math.sin(t / 3) / 30)
  const a = randomSignals(d, 12, 60, 7)
  const b = randomSignals(d, 12, 60, 7)
  assert.deepEqual(a.top(30), b.top(30))
  const share = (fn: (t: number) => boolean) => Array.from({ length: 48 }, (_, k) => fn(12 + k)).filter(Boolean).length
  assert.equal(share(a.trend), share((t) => marketTrendPositive(d, t)))
})

test('French CSV parser reads the first monthly table and stops at the blank line', () => {
  const csv = 'note\n\n  Average Value Weighted Returns -- Monthly\n,A,B\n192607,   1.44,  -2.00\n192608,   0.50,   1.00\n\n  Equal Weighted\n,A,B\n192607, 9, 9\n'
  const parsed = parseFrenchMonthly(csv)
  assert.deepEqual(parsed.header, ['A', 'B'])
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.rows[0].values[1], -0.02)
  assert.throws(() => parseFrenchMonthly(',A\n192607, -99.99\n'), /缺失/)
})
