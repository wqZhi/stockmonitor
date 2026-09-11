import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import type { CompanyFacts } from './financial-safety.ts'
import { buildValuationPercentile } from './valuation.ts'

/** `count` daily bars ending today, priced by `priceAt`. */
function bars(count: number, priceAt: (index: number) => number): readonly MarketBar[] {
  return Array.from({ length: count }, (_, index) => {
    const close = priceAt(index)
    const date = new Date(Date.UTC(2021, 0, 4) + index * 86_400_000).toISOString().slice(0, 10)
    return { timestamp: `${date}T21:00:00.000Z`, open: close, high: close, low: close, close, volume: 1 }
  })
}

/** Annual EPS filed each February for the prior year. */
function epsFacts(byYear: Record<number, number>): CompanyFacts {
  return { facts: { 'us-gaap': { EarningsPerShareDiluted: { units: { 'USD/shares':
    Object.entries(byYear).map(([year, val]) => ({
      start: `${year}-01-01`, end: `${year}-12-31`, val, filed: `${Number(year) + 1}-02-15`,
    })),
  } } } } }
}

const EPS = epsFacts({ 2020: 5, 2021: 5, 2022: 5, 2023: 5, 2024: 5, 2025: 5, 2026: 5 })

test('a percentile is reported against the company own history', () => {
  // Price climbs from 50 to 150 on flat EPS of 5, so the multiple runs 10x -> 30x and
  // today sits at the top.
  const result = buildValuationPercentile('XXXX', bars(2_200, (index) => 50 + index * 0.0455), EPS)
  assert.equal(result.status, 'AVAILABLE')
  assert.ok((result.percentile ?? 0) > 90, `末期估值应在高分位，实际 ${result.percentile}`)
  assert.ok((result.currentPe ?? 0) > (result.medianPe ?? 0))
  assert.ok((result.minPe ?? 0) < (result.maxPe ?? 0))
})

test('a cheap multiple lands in a low percentile', () => {
  const result = buildValuationPercentile('XXXX', bars(2_200, (index) => 150 - index * 0.0455), EPS)
  assert.ok((result.percentile ?? 100) < 10, `末期估值应在低分位，实际 ${result.percentile}`)
})

test('history is point-in-time: a restatement does not rewrite past multiples', () => {
  const restated: CompanyFacts = { facts: { 'us-gaap': { EarningsPerShareDiluted: { units: { 'USD/shares': [
    { start: '2021-01-01', end: '2021-12-31', val: 5, filed: '2022-02-15' },
    { start: '2021-01-01', end: '2021-12-31', val: 1, filed: '2025-06-01' },
    { start: '2022-01-01', end: '2022-12-31', val: 5, filed: '2023-02-15' },
    { start: '2023-01-01', end: '2023-12-31', val: 5, filed: '2024-02-15' },
    { start: '2024-01-01', end: '2024-12-31', val: 5, filed: '2025-02-15' },
    { start: '2025-01-01', end: '2025-12-31', val: 5, filed: '2026-02-15' },
  ] } } } } }
  const result = buildValuationPercentile('XXXX', bars(2_200, () => 100), restated)
  const in2023 = result.history?.find((point) => point.date.startsWith('2023-0'))
  assert.equal(in2023?.eps, 5, '2023 年看到的是当时已提交的 EPS，不是 2025 年重述后的 1')
})

test('loss-making years are skipped rather than plotted as a distorted multiple', () => {
  const withLoss = epsFacts({ 2020: 5, 2021: -2, 2022: 5, 2023: 5, 2024: 5, 2025: 5, 2026: 5 })
  const result = buildValuationPercentile('XXXX', bars(2_200, () => 100), withLoss)
  assert.ok(result.history?.every((point) => point.eps > 0), '亏损年份不得产生负 PE')

  // FY2021's loss is filed on 2022-02-15, so it is the visible annual EPS from that date
  // until FY2022 is filed a year later. Those samples must be absent — while early 2022,
  // still reading FY2020, legitimately remains.
  const blackout = result.history?.filter((point) => point.date >= '2022-02-15' && point.date < '2023-02-15')
  assert.deepEqual(blackout, [], '亏损 EPS 可见期间不得产生任何估值点')
  assert.ok(result.history?.some((point) => point.date < '2022-02-15'), '亏损提交之前的采样点应保留')
})

test('too few usable samples reports insufficient data instead of a percentile', () => {
  const result = buildValuationPercentile('XXXX', bars(200, () => 100), EPS)
  assert.equal(result.status, 'INSUFFICIENT_DATA')
  assert.equal(result.percentile, undefined)
  assert.match(result.reason, /分位没有意义/)
})

test('a company that never filed EPS yields no valuation at all', () => {
  const result = buildValuationPercentile('XXXX', bars(2_200, () => 100), { facts: {} })
  assert.equal(result.status, 'INSUFFICIENT_DATA')
  assert.equal(result.samples, 0)
})
