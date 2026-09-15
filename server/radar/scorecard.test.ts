import assert from 'node:assert/strict'
import test from 'node:test'

import type { RadarHorizon } from './outcomes.ts'
import {
  buildCaptureScorecard, buildDiscoveryScorecard, MINIMUM_INDEPENDENT_PERIODS,
  type CommitmentResultRow, type SettledOutcomeRow,
} from './scorecard.ts'

/** 百分比是浮点运算结果；项目其余部分同样用容差比较而不是四舍五入存储。 */
const closeTo = (actual: number | null, expected: number, label = '') =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9,
    `${label} 期望 ≈${expected}，实得 ${actual}`)

const row = (overrides: Partial<SettledOutcomeRow> = {}): SettledOutcomeRow => ({
  sessionDate: '2026-09-11', symbol: 'MU', horizon: '5D', rank: 1,
  returnPct: 5, spyReturnPct: 1, poolMedianReturnPct: 2,
  maxReturnPct: 8, minReturnPct: -3, ...overrides,
})

const build = (rows: readonly SettledOutcomeRow[], pending = 0, unresolvable = 0) =>
  buildDiscoveryScorecard({ ruleVersion: 'rank-v1', rows, pendingRows: pending, unresolvableRows: unresolvable })

const at = (card: ReturnType<typeof build>, horizon: RadarHorizon) =>
  card.horizons.find((entry) => entry.horizon === horizon)!

test('样本单位是独立周期，不是行数——同一天的两百条只算一次观察', () => {
  // 一个交易日、200 条已结算
  const rows = Array.from({ length: 200 }, (_, index) =>
    row({ symbol: `S${index}`, rank: index + 1 }))
  const card = at(build(rows), '5D')

  assert.equal(card.settledRows, 200)
  assert.equal(card.settledSessions, 1)
  assert.equal(card.independentPeriods, 0, '1 个交易日不足一个 5 日独立周期')
  assert.equal(card.sufficient, false, '200 行不是 200 个样本')
})

test('独立周期按 horizon 长度折算，达到门槛才敢说样本够', () => {
  const sessionsFor = (count: number) => Array.from({ length: count }, (_, index) =>
    row({ sessionDate: `2026-${String(1 + Math.floor(index / 28)).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')}` }))

  const enough = at(build(sessionsFor(5 * MINIMUM_INDEPENDENT_PERIODS)), '5D')
  assert.equal(enough.independentPeriods, MINIMUM_INDEPENDENT_PERIODS)
  assert.equal(enough.sufficient, true)

  const notEnough = at(build(sessionsFor(5 * MINIMUM_INDEPENDENT_PERIODS - 5)), '5D')
  assert.equal(notEnough.sufficient, false)
})

test('主基准是池内中位数而不是 SPY——排序只能拿它排的池子来量', () => {
  const rows = [
    row({ symbol: 'A', rank: 1, returnPct: 10, poolMedianReturnPct: 2 }),
    row({ symbol: 'B', rank: 2, returnPct: 4, poolMedianReturnPct: 2 }),
    row({ symbol: 'C', rank: 30, returnPct: 2, poolMedianReturnPct: 2 }),
    row({ symbol: 'D', rank: 31, returnPct: -6, poolMedianReturnPct: 2 }),
  ]
  const card = at(build(rows), '5D')
  assert.equal(card.displayed.count, 2, '只有 rank ≤ 25 进入展示组')
  assert.equal(card.displayed.medianExcessVsPoolPct, 5, '(8 + 2) / 2')
  assert.equal(card.displayed.hitRateVsPool, 1)
  assert.equal(card.pool.count, 4)
  assert.equal(card.pool.hitRateVsPool, 0.5)
})

test('胜率永远和分布一起给——右尾、最差、区间最高最低', () => {
  const rows = [
    row({ symbol: 'WIN', returnPct: 120, maxReturnPct: 200, minReturnPct: -35 }),
    row({ symbol: 'FLAT', rank: 2, returnPct: 1, maxReturnPct: 6, minReturnPct: -4 }),
    row({ symbol: 'LOSS', rank: 3, returnPct: -40, maxReturnPct: 3, minReturnPct: -45 }),
  ]
  const card = at(build(rows), '5D').displayed
  assert.equal(card.rightTailCount, 1, '>= +50% 的条数必须单列，胜率看不出右尾')
  assert.equal(card.worstReturnPct, -40)
  assert.equal(card.medianMaxReturnPct, 6, '曾经可以拿到多少')
  assert.equal(card.medianMinReturnPct, -35, '拿住它要承受多少')
})

test('池内中位数缺失时胜率为 null，不退化成跑赢 SPY', () => {
  const rows = [row({ poolMedianReturnPct: null }), row({ symbol: 'B', rank: 2, poolMedianReturnPct: null })]
  const card = at(build(rows), '5D').displayed
  assert.equal(card.hitRateVsPool, null)
  assert.equal(card.medianExcessVsPoolPct, null)
  assert.equal(card.medianReturnPct, 5, '收益本身仍然可算')
})

test('SPY 缺失时门禁增量为 null——没量到的比较不能变成有利的比较', () => {
  assert.equal(at(build([row({ spyReturnPct: null })]), '5D').poolMedianVsSpyPct, null)
  assert.equal(at(build([row({ returnPct: 5, spyReturnPct: 1 })]), '5D').poolMedianVsSpyPct, 4)
})

test('四个 horizon 各自独立成卡，没有数据的也列出来', () => {
  const card = build([row({ horizon: '20D' })], 900, 3)
  assert.deepEqual(card.horizons.map((entry) => entry.horizon), ['5D', '20D', '60D', '120D'])
  assert.equal(at(card, '5D').settledRows, 0)
  assert.equal(at(card, '5D').displayed.medianReturnPct, null, '没有样本时是 null 而不是 0')
  assert.equal(at(card, '20D').settledRows, 1)
  assert.deepEqual({ pending: card.pendingRows, unresolvable: card.unresolvableRows },
    { pending: 900, unresolvable: 3 })
})

// ---- 用户自己的成绩单 ----

const commitment = (overrides: Partial<CommitmentResultRow> = {}): CommitmentResultRow => ({
  commitmentId: 'c1', ticker: 'MU', entrySessionDate: '2026-09-11', entryPrice: 100,
  status: 'CLOSED', currentPrice: 110, listReturnPct: 4, ...overrides,
})

test('你的基准是「当天等权买下整张名单」——这才隔离出你的挑选', () => {
  const card = buildCaptureScorecard([
    commitment({ commitmentId: 'a', currentPrice: 110, listReturnPct: 4 }),
    commitment({ commitmentId: 'b', currentPrice: 98, listReturnPct: 4 }),
  ])
  closeTo(card.medianReturnPct, 4, '(+10 + -2) / 2')
  assert.equal(card.hitRateVsList, 0.5, '一笔跑赢名单，一笔跑输')
  closeTo(card.medianExcessVsListPct, 0, '(+6 + -6) / 2')
})

test('没有价格的承诺不计入收益，但单独计数——不静默当成 0%', () => {
  const card = buildCaptureScorecard([
    commitment({ commitmentId: 'a', currentPrice: 120 }),
    commitment({ commitmentId: 'b', currentPrice: null, status: 'OPEN' }),
  ])
  assert.deepEqual({ priced: card.priced, unpriced: card.unpriced }, { priced: 1, unpriced: 1 })
  closeTo(card.medianReturnPct, 20, '只用能定价的那笔')
})

test('少于门槛笔数时不声称有优势', () => {
  const few = buildCaptureScorecard([commitment()])
  assert.equal(few.sufficient, false)
  const many = buildCaptureScorecard(Array.from({ length: MINIMUM_INDEPENDENT_PERIODS },
    (_, index) => commitment({ commitmentId: `c${index}` })))
  assert.equal(many.sufficient, true)
})

test('一笔都没有时全部为 null，不是 0', () => {
  const card = buildCaptureScorecard([])
  assert.deepEqual(
    [card.medianReturnPct, card.hitRateVsList, card.bestReturnPct, card.worstReturnPct],
    [null, null, null, null],
  )
  assert.equal(card.sufficient, false)
})
