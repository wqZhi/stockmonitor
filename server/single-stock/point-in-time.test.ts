import assert from 'node:assert/strict'
import test from 'node:test'

import { asOfCompanyFacts } from './point-in-time.ts'
import { assessFinancialSafety, type CompanyFacts } from './financial-safety.ts'

const RESTATED: CompanyFacts = { facts: { 'us-gaap': {
  NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
    { start: '2024-01-01', end: '2024-12-31', val: 9_000_000_000, filed: '2025-02-01' },
    { start: '2024-01-01', end: '2024-12-31', val: 4_000_000_000, filed: '2026-03-01' },
    { start: '2025-01-01', end: '2025-12-31', val: 8_000_000_000, filed: '2026-02-01' },
  ] } },
  OperatingIncomeLoss: { units: { USD: [
    { start: '2024-01-01', end: '2024-12-31', val: 7_000_000_000, filed: '2025-02-01' },
    { start: '2025-01-01', end: '2025-12-31', val: 6_000_000_000, filed: '2026-02-01' },
  ] } },
  CashAndCashEquivalentsAtCarryingValue: { units: { USD: [
    { end: '2024-12-31', val: 20_000_000_000, filed: '2025-02-01' },
    { end: '2025-12-31', val: 25_000_000_000, filed: '2026-02-01' },
  ] } },
} } }

test('a fact filed after the as-of date is invisible', () => {
  const view = asOfCompanyFacts(RESTATED, '2025-06-30')
  const entries = view.facts?.['us-gaap'].NetCashProvidedByUsedInOperatingActivities.units?.USD ?? []
  assert.deepEqual(entries.map((entry) => entry.end), ['2024-12-31'], '2025 财年当时尚未提交')
  assert.equal(entries[0].val, 9_000_000_000)
})

test('a later restatement does not leak into an earlier view', () => {
  const during2025 = asOfCompanyFacts(RESTATED, '2025-06-30')
  const today = asOfCompanyFacts(RESTATED, '2026-09-10')
  const valueAt = (facts: CompanyFacts, end: string) =>
    (facts.facts?.['us-gaap'].NetCashProvidedByUsedInOperatingActivities.units?.USD ?? [])
      .find((entry) => entry.end === end)?.val

  assert.equal(valueAt(during2025, '2024-12-31'), 9_000_000_000, '当时看到的是原始数字')
  assert.equal(valueAt(today, '2024-12-31'), 4_000_000_000, '今天看到的是重述后的数字')
})

test('the restatement changes the rating, which is why a backtest must use the as-of view', () => {
  const naive = assessFinancialSafety('XXXX', RESTATED)
  const pit = assessFinancialSafety('XXXX', asOfCompanyFacts(RESTATED, '2025-06-30'))
  assert.equal(naive.asOf, '2025-12-31', '不做 PIT 会用上当时还不存在的财年')
  assert.equal(pit.asOf, '2024-12-31')
  assert.equal(pit.operatingCashFlow, 9_000_000_000)
})

test('an entry without a filing date is dropped rather than assumed visible', () => {
  const unstamped: CompanyFacts = { facts: { 'us-gaap': {
    OperatingIncomeLoss: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 1 }] } },
  } } }
  assert.deepEqual(asOfCompanyFacts(unstamped, '2026-01-01').facts, {},
    '无法证明其在当日之前已提交，就不得视为可见')
})

test('a view taken before any filing existed is empty, not partially populated', () => {
  assert.deepEqual(asOfCompanyFacts(RESTATED, '2020-01-01').facts, {})
})

test('an invalid as-of date is rejected instead of silently passing everything through', () => {
  assert.throws(() => asOfCompanyFacts(RESTATED, 'not-a-date'), /point-in-time 日期无效/)
})
