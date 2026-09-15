import assert from 'node:assert/strict'
import test from 'node:test'

import { median, resolveRadarOutcome, type SessionClose } from './outcomes.ts'

/** 百分比是浮点运算结果；项目其余部分同样用容差比较而不是四舍五入存储。 */
const closeTo = (actual: number | null, expected: number, label = '') =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9,
    `${label} 期望 ≈${expected}，实得 ${actual}`)

/** Sessions from 2026-09-01, one per entry, weekends ignored for arithmetic clarity. */
const series = (closes: readonly number[], from = 1): readonly SessionClose[] =>
  closes.map((close, index) => ({
    sessionDate: `2026-09-${String(from + index).padStart(2, '0')}`,
    close,
  }))

test('进场价用进榜当日收盘——名单是收盘后发布的，用次日开盘会白送一个跳空', () => {
  const result = resolveRadarOutcome({
    entrySessionDate: '2026-09-01',
    horizon: '5D',
    closes: series([100, 102, 104, 103, 108, 110]),
  })
  assert.equal(result.status, 'RESOLVED')
  if (result.status !== 'RESOLVED') return
  assert.equal(result.entryPrice, 100)
  assert.equal(result.exitPrice, 110)
  closeTo(result.returnPct, 10)
  assert.equal(result.targetSessionDate, '2026-09-06')
})

test('同时记录区间最高与最低——胜率单独看会误判右尾产品', () => {
  // 先涨到 150 再回落到 90，最后收在 120
  const result = resolveRadarOutcome({
    entrySessionDate: '2026-09-01',
    horizon: '5D',
    closes: series([100, 130, 150, 95, 90, 120]),
  })
  assert.equal(result.status, 'RESOLVED')
  if (result.status !== 'RESOLVED') return
  closeTo(result.returnPct, 20)
  closeTo(result.maxReturnPct, 50, '跑到过 +50% 必须留痕，否则看不出右尾')
  closeTo(result.minReturnPct, -10, '中途 -10% 必须留痕，否则看不出拿住它要承受什么')
})

test('交易日不足记为 PENDING 而不是 UNRESOLVABLE——「还没到期」不是「测不了」', () => {
  const result = resolveRadarOutcome({
    entrySessionDate: '2026-09-01',
    horizon: '20D',
    closes: series([100, 102, 104]),
  })
  assert.equal(result.status, 'PENDING')
  if (result.status !== 'PENDING') return
  assert.deepEqual(
    { available: result.sessionsAvailable, required: result.sessionsRequired },
    { available: 2, required: 20 },
  )
})

test('行情里没有进榜日那根时报 UNRESOLVABLE，并说明实际覆盖区间', () => {
  const result = resolveRadarOutcome({
    entrySessionDate: '2026-08-15',
    horizon: '5D',
    closes: series([100, 102, 104, 103, 108, 110]),
  })
  assert.equal(result.status, 'UNRESOLVABLE')
  if (result.status !== 'UNRESOLVABLE') return
  assert.match(result.reason, /没有进榜日 2026-08-15/)
  assert.match(result.reason, /2026-09-01 至 2026-09-06/)
})

test('进榜日之后的价格有缺口时不结算——半条结算比没有更糟', () => {
  const broken = [...series([100, 102, 104, 103, 108, 110])]
  const result = resolveRadarOutcome({
    entrySessionDate: '2026-09-01',
    horizon: '5D',
    closes: broken.map((bar, index) => index === 3 ? { ...bar, close: Number.NaN } : bar),
  })
  assert.equal(result.status, 'UNRESOLVABLE')
})

test('SPY 缺失时基准为 null 而不是 0——没量到的比较不能变成有利的比较', () => {
  const noBenchmark = resolveRadarOutcome({
    entrySessionDate: '2026-09-01', horizon: '5D', closes: series([100, 1, 1, 1, 1, 110]),
  })
  assert.equal(noBenchmark.status === 'RESOLVED' ? noBenchmark.spyReturnPct : 'x', null)

  const shortBenchmark = resolveRadarOutcome({
    entrySessionDate: '2026-09-01', horizon: '5D', closes: series([100, 1, 1, 1, 1, 110]),
    benchmarkCloses: series([500, 505]),
  })
  assert.equal(shortBenchmark.status === 'RESOLVED' ? shortBenchmark.spyReturnPct : 'x', null,
    '基准序列不覆盖目标日时同样是 null')
})

test('SPY 覆盖同一区间时算出同期基准收益', () => {
  const result = resolveRadarOutcome({
    entrySessionDate: '2026-09-01', horizon: '5D',
    closes: series([100, 101, 102, 103, 104, 110]),
    benchmarkCloses: series([500, 501, 502, 503, 504, 525]),
  })
  closeTo(result.status === 'RESOLVED' ? result.spyReturnPct : null, 5)
})

test('中位数用于池内基准，空集返回 null', () => {
  assert.equal(median([]), null)
  assert.equal(median([3]), 3)
  assert.equal(median([1, 3]), 2)
  assert.equal(median([5, 1, 3]), 3, '奇数取中间，不受顺序影响')
  assert.equal(median([-10, 0, 2, 100]), 1)
})
