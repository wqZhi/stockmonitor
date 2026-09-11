import assert from 'node:assert/strict'
import test from 'node:test'

import type { DrawdownDecomposition } from '../market/drawdown-decomposition.ts'
import type { FinancialSafety } from '../single-stock/financial-safety.ts'
import { buildDrawdownGrid, loadDrawdownGridConfig } from './drawdown-grid.ts'

const CONFIG = loadDrawdownGridConfig()

const decomposition = (overrides: Partial<DrawdownDecomposition> = {}): DrawdownDecomposition => ({
  symbol: 'SNDK', sectorEtf: 'SMH', sectorLabel: '半导体',
  stockDrawdownPct: -43, sectorDrawdownPct: -38, marketDrawdownPct: -6,
  excessVsSectorPct: -5, sectorExcessVsMarketPct: -32,
  classification: 'SECTOR_CYCLE', reason: '半导体整体比大盘多跌 32%，属板块级下跌',
  ...overrides,
})

const safety = (overrides: Partial<FinancialSafety> = {}): FinancialSafety => ({
  symbol: 'SNDK', rating: 'RESILIENT', reasons: ['经营现金流为正'], ...overrides,
})

/** $100k portfolio, nothing held yet, $20k of cash available. */
const SIZING = { portfolioValueCents: 10_000_000, currentPositionBps: 0, cashLimitCents: 2_000_000 }

test('a sector-cycle drawdown in a solvent company produces the full ladder', () => {
  const plan = buildDrawdownGrid('SNDK', decomposition(), safety(), SIZING)
  assert.equal(plan.status, 'ELIGIBLE')
  assert.deepEqual(plan.bands.map((band) => band.drawdownPct), [-30, -40, -50, -60])
  assert.deepEqual(plan.bands.map((band) => band.triggered), [true, true, false, false],
    '当前 -43%，前两档已触发')
  assert.equal(plan.deepestTriggeredPct, -40)
})

test('the ladder sums exactly to the allocation and never breaches the position cap', () => {
  const plan = buildDrawdownGrid('SNDK', decomposition(), safety(), SIZING)
  const total = plan.bands.reduce((sum, band) => sum + band.amountCents, 0)
  assert.equal(total, plan.totalAllocationCents, '各档之和必须等于总额度，不得因取整漏钱')
  assert.equal(plan.bands.at(-1)?.cumulativeAmountCents, plan.totalAllocationCents)
  assert.ok(plan.bands.at(-1)!.cumulativePositionBps <= CONFIG.maxPositionBps,
    '加满全部档位后仍不得超过单票上限')
})

test('the allocation is the lesser of position headroom and available cash', () => {
  // 8% of a $100k portfolio is $8k, so with $20k of cash the position cap binds.
  const capBound = buildDrawdownGrid('SNDK', decomposition(), safety(), SIZING)
  assert.equal(capBound.totalAllocationCents, 800_000, '8% × $100k = $8k')

  // With only $3k of cash, cash binds instead — the ladder never plans money that is
  // not there, however much position headroom remains.
  const cashBound = buildDrawdownGrid('SNDK', decomposition(), safety(), { ...SIZING, cashLimitCents: 300_000 })
  assert.equal(cashBound.totalAllocationCents, 300_000)
  assert.equal(cashBound.bands.reduce((sum, band) => sum + band.amountCents, 0), 300_000)
})

test('an existing position shrinks the ladder rather than stacking on top of the cap', () => {
  const plan = buildDrawdownGrid('SNDK', decomposition(), safety(),
    { ...SIZING, currentPositionBps: 600, cashLimitCents: 99_000_000 })
  assert.equal(plan.totalAllocationCents, 200_000, '已持 6%，上限 8%，只剩 2% 的空间')
  assert.ok(plan.bands.at(-1)!.cumulativePositionBps <= CONFIG.maxPositionBps)
})

test('a position already at the cap is blocked instead of being offered a ladder', () => {
  const plan = buildDrawdownGrid('SNDK', decomposition(), safety(), { ...SIZING, currentPositionBps: 800 })
  assert.equal(plan.status, 'BLOCKED')
  assert.match(plan.blockedReason ?? '', /已达上限/)
  assert.deepEqual(plan.bands, [])
})

test('a company-specific decline is blocked — this is the knife-catching gate', () => {
  const plan = buildDrawdownGrid('XXXX', decomposition({
    classification: 'STOCK_SPECIFIC', reason: '行业未同步下跌，它却多跌 40%',
  }), safety(), SIZING)
  assert.equal(plan.status, 'BLOCKED')
  assert.match(plan.blockedReason ?? '', /公司自身问题/)
  assert.match(plan.blockedReason ?? '', /不会反弹的刀/)
})

test('a high-risk balance sheet is blocked even during a genuine sector cycle', () => {
  const plan = buildDrawdownGrid('XXXX', decomposition(), safety({
    rating: 'HIGH_RISK', reasons: ['利息保障 0.85x，付息吃力'],
  }), SIZING)
  assert.equal(plan.status, 'BLOCKED')
  assert.match(plan.blockedReason ?? '', /HIGH_RISK/)
})

test('an unchecked balance sheet is blocked: not checked is not safe', () => {
  const plan = buildDrawdownGrid('XXXX', decomposition(), undefined, SIZING)
  assert.equal(plan.status, 'BLOCKED')
  assert.match(plan.blockedReason ?? '', /未检查不等于安全/)
})

test('insufficient financial data is blocked rather than treated as adequate', () => {
  const plan = buildDrawdownGrid('JPM', decomposition(), safety({
    rating: 'INSUFFICIENT_DATA', reasons: ['缺少 营业利润'],
  }), SIZING)
  assert.equal(plan.status, 'BLOCKED')
})

test('a shallow pullback reports that the first band is not yet reached', () => {
  const plan = buildDrawdownGrid('SNDK', decomposition({
    classification: 'NOT_IN_DRAWDOWN', stockDrawdownPct: -8,
  }), safety(), SIZING)
  assert.equal(plan.status, 'BLOCKED')
  assert.match(plan.blockedReason ?? '', /尚未到第一档/)
})

test('a systemic drawdown in a solvent company is eligible', () => {
  const plan = buildDrawdownGrid('AAPL', decomposition({ classification: 'BROAD_MARKET' }), safety(), SIZING)
  assert.equal(plan.status, 'ELIGIBLE', '大盘整体回撤中的稳健公司是合格的加仓对象')
})

test('every eligible plan states that it forecasts nothing and places no orders', () => {
  const notes = buildDrawdownGrid('SNDK', decomposition(), safety(), SIZING).notes.join(' ')
  assert.match(notes, /不含任何对底部的预测/)
  assert.match(notes, /纸面计划/)
  assert.match(notes, /不下单/)
})

test('the ladder deepens as the decline deepens, without any change of view', () => {
  const at31 = buildDrawdownGrid('SNDK', decomposition({ stockDrawdownPct: -31 }), safety(), SIZING)
  const at61 = buildDrawdownGrid('SNDK', decomposition({ stockDrawdownPct: -61 }), safety(), SIZING)
  assert.equal(at31.bands.filter((band) => band.triggered).length, 1)
  assert.equal(at61.bands.filter((band) => band.triggered).length, 4)
  assert.equal(at31.totalAllocationCents, at61.totalAllocationCents, '总额度不随跌幅改变，只是触发更多档')
})

test('spreading the same capital across bands beats buying the high', () => {
  // The SanDisk shape that motivated the ladder: a peak at 2300, a trough near 1000, a
  // recovery to 1700. Same capital, three ways to deploy it.
  const peak = 2300
  const priceAt = (drawdownPct: number) => peak * (1 + drawdownPct / 100)
  const recovery = 1700

  const plan = buildDrawdownGrid('SNDK', decomposition({ stockDrawdownPct: -57 }), safety(),
    { portfolioValueCents: 10_000_000, currentPositionBps: 0, cashLimitCents: 99_000_000 })
  const filled = plan.bands.filter((band) => band.triggered)
  assert.deepEqual(filled.map((band) => band.drawdownPct), [-30, -40, -50],
    '-57% 只触发前三档；把未触发的 -60 档算进成本等于假设了一笔没发生的成交')

  const shares = filled.reduce((total, band) => total + band.amountCents / priceAt(band.drawdownPct), 0)
  const invested = filled.reduce((total, band) => total + band.amountCents, 0)
  const gridAverageCost = invested / shares
  const gridReturnPct = (recovery / gridAverageCost - 1) * 100
  const lumpSumReturnPct = (recovery / peak - 1) * 100

  assert.ok(lumpSumReturnPct < -25, `一把梭在高点买入，涨回 1700 仍亏 ${lumpSumReturnPct.toFixed(1)}%`)
  assert.ok(gridReturnPct > 20, `网格均价 ${gridAverageCost.toFixed(0)}，涨回 1700 盈利 ${gridReturnPct.toFixed(1)}%`)
  assert.ok(gridReturnPct - lumpSumReturnPct > 45, '两者差距应超过 45 个百分点')

  // The perfect entry is better still — and is exactly what no method can obtain.
  assert.ok((recovery / 1000 - 1) * 100 > gridReturnPct, '精准抄底更优，但事前无法获得')
})

test('valuation does not gate the grid, whatever the multiple says', () => {
  // The grid reads only the drawdown decomposition and the solvency check. Valuation is
  // measurement: if it ever becomes a gate, that must be a deliberate change with
  // evidence behind it, not something that leaked in through a shared input object.
  const args = [
    'SNDK', decomposition(), safety(),
    { portfolioValueCents: 10_000_000, currentPositionBps: 0, cashLimitCents: 99_000_000 },
  ] as const
  const plan = buildDrawdownGrid(...args)
  assert.equal(plan.status, 'ELIGIBLE')
  // Function.length counts parameters before the first default, so 4 here (config
  // defaults). The point is that the signature takes no valuation input at all.
  assert.equal(buildDrawdownGrid.length, 4, '必填入参仍为：标的、回撤分解、财务安全、仓位——没有估值')
  assert.doesNotMatch(JSON.stringify(plan), /valuation|估值|市盈|percentile/i, '网格输出不得引用估值')
})
