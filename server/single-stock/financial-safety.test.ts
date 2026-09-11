import assert from 'node:assert/strict'
import test from 'node:test'

import { assessFinancialSafety, type CompanyFacts, type XbrlEntry } from './financial-safety.ts'

interface Reading { readonly annual?: number; readonly instant?: number }

/** Builds a minimal companyfacts payload with one annual or instant entry per tag. */
function facts(tags: Record<string, Reading>): CompanyFacts {
  const usGaap: Record<string, { units: Record<string, XbrlEntry[]> }> = {}
  for (const [tag, reading] of Object.entries(tags)) {
    const entry = reading.annual !== undefined
      ? { start: '2025-01-01', end: '2025-12-31', val: reading.annual, form: '10-K', filed: '2026-02-01' }
      : { end: '2025-12-31', val: reading.instant, form: '10-K', filed: '2026-02-01' }
    usGaap[tag] = { units: { USD: [entry] } }
  }
  return { facts: { 'us-gaap': usGaap } }
}

const HEALTHY = {
  NetCashProvidedByUsedInOperatingActivities: { annual: 30_000_000_000 },
  OperatingIncomeLoss: { annual: 25_000_000_000 },
  DepreciationDepletionAndAmortization: { annual: 5_000_000_000 },
  InterestExpense: { annual: 1_000_000_000 },
  CashAndCashEquivalentsAtCarryingValue: { instant: 20_000_000_000 },
  DebtCurrent: { instant: 5_000_000_000 },
  LongTermDebtNoncurrent: { instant: 30_000_000_000 },
}

test('a cash-generating company with ordinary leverage is resilient', () => {
  const result = assessFinancialSafety('AAPL', facts(HEALTHY))
  assert.equal(result.rating, 'RESILIENT')
  assert.equal(result.netDebtToEbitda, 0.5, '(35B 债 - 20B 现金) / 30B EBITDA')
  assert.equal(result.interestCoverage, 25)
  assert.equal(result.cashToShortTermDebt, 4)
  assert.equal(result.asOf, '2025-12-31')
})

test('negative operating cash flow is high risk regardless of everything else', () => {
  const result = assessFinancialSafety('XXXX', facts({ ...HEALTHY,
    NetCashProvidedByUsedInOperatingActivities: { annual: -2_000_000_000 },
  }))
  assert.equal(result.rating, 'HIGH_RISK')
  assert.match(result.reasons.join(' '), /经营现金流为负/)
})

test('net debt with non-positive EBITDA is high risk, not an unmeasurable blank', () => {
  const result = assessFinancialSafety('XXXX', facts({ ...HEALTHY,
    OperatingIncomeLoss: { annual: -8_000_000_000 },
    DepreciationDepletionAndAmortization: { annual: 1_000_000_000 },
  }))
  assert.equal(result.rating, 'HIGH_RISK')
  assert.equal(result.netDebtToEbitda, undefined)
  assert.match(result.reasons.join(' '), /无法自我偿债/)
})

test('extreme leverage and thin interest cover are each escalated to high risk', () => {
  const levered = assessFinancialSafety('XXXX', facts({ ...HEALTHY,
    LongTermDebtNoncurrent: { instant: 220_000_000_000 },
  }))
  assert.equal(levered.rating, 'HIGH_RISK')
  assert.match(levered.reasons.join(' '), /杠杆极高/)

  const strained = assessFinancialSafety('XXXX', facts({ ...HEALTHY,
    InterestExpense: { annual: 20_000_000_000 },
  }))
  assert.equal(strained.rating, 'HIGH_RISK')
  assert.match(strained.reasons.join(' '), /付息吃力/)
})

test('moderate leverage is flagged without being called high risk', () => {
  const result = assessFinancialSafety('XXXX', facts({ ...HEALTHY,
    LongTermDebtNoncurrent: { instant: 150_000_000_000 },
  }))
  assert.equal(result.rating, 'MODERATE')
  assert.match(result.reasons.join(' '), /杠杆偏高/)
})

test('a debt-free company is resilient rather than divided by zero', () => {
  const result = assessFinancialSafety('XXXX', facts({
    NetCashProvidedByUsedInOperatingActivities: { annual: 5_000_000_000 },
    OperatingIncomeLoss: { annual: 4_000_000_000 },
    CashAndCashEquivalentsAtCarryingValue: { instant: 10_000_000_000 },
  }))
  assert.equal(result.rating, 'RESILIENT')
  assert.equal(result.netDebtToEbitda, 0, '净现金视为零杠杆')
  assert.equal(result.interestCoverage, undefined)
  assert.equal(result.cashToShortTermDebt, undefined)
})

test('a bank-shaped filing fails closed instead of being rated safe', () => {
  const result = assessFinancialSafety('JPM', facts({
    CashAndCashEquivalentsAtCarryingValue: { instant: 500_000_000_000 },
  }))
  assert.equal(result.rating, 'INSUFFICIENT_DATA')
  assert.deepEqual(result.missing, ['经营现金流', '营业利润'])
  assert.match(result.reasons.join(' '), /银行与 REITs/)
})

test('quarterly durations are not annualized into a wrong ratio', () => {
  const quarterly: CompanyFacts = { facts: { 'us-gaap': {
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
      { start: '2025-10-01', end: '2025-12-31', val: 8_000_000_000, form: '10-Q', filed: '2026-01-20' },
    ] } },
    OperatingIncomeLoss: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 25_000_000_000 }] } },
    CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: '2025-12-31', val: 20_000_000_000 }] } },
  } } }
  const result = assessFinancialSafety('XXXX', quarterly)
  assert.equal(result.rating, 'INSUFFICIENT_DATA', '只有季度现金流时不得乘以四当作全年')
})

test('the most recent fiscal year wins, and a restatement of it wins over the original', () => {
  const restated: CompanyFacts = { facts: { 'us-gaap': {
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
      { start: '2024-01-01', end: '2024-12-31', val: 1_000_000_000, filed: '2025-02-01' },
      { start: '2025-01-01', end: '2025-12-31', val: 3_000_000_000, filed: '2026-02-01' },
      { start: '2025-01-01', end: '2025-12-31', val: 2_000_000_000, filed: '2026-06-01' },
    ] } },
    OperatingIncomeLoss: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 4_000_000_000 }] } },
    CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: '2025-12-31', val: 5_000_000_000 }] } },
  } } }
  const result = assessFinancialSafety('XXXX', restated)
  assert.equal(result.operatingCashFlow, 2_000_000_000, '同一期间取最后提交的重述版本')
})

test('an alias is used when the primary tag is absent', () => {
  const result = assessFinancialSafety('XXXX', facts({
    NetCashProvidedByUsedInOperatingActivitiesContinuingOperations: { annual: 5_000_000_000 },
    OperatingIncomeLoss: { annual: 4_000_000_000 },
    CashAndCashEquivalentsAtCarryingValue: { instant: 10_000_000_000 },
  }))
  assert.equal(result.rating, 'RESILIENT')
  assert.equal(result.operatingCashFlow, 5_000_000_000)
})

test('a ratio is never built from two different fiscal years', () => {
  // Ford's real shape: an operating loss reported for 2025, but interest expense last
  // tagged for 2023. Mixing them produced a coverage of -1.2x for a company generating
  // $21B of operating cash flow.
  const crossPeriod: CompanyFacts = { facts: { 'us-gaap': {
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
      { start: '2025-01-01', end: '2025-12-31', val: 21_000_000_000, form: '10-K' },
    ] } },
    OperatingIncomeLoss: { units: { USD: [
      { start: '2025-01-01', end: '2025-12-31', val: -9_170_000_000, form: '10-K' },
    ] } },
    InterestExpense: { units: { USD: [
      { start: '2023-01-01', end: '2023-12-31', val: 7_610_000_000, form: '10-K' },
    ] } },
    CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: '2025-12-31', val: 22_000_000_000 }] } },
  } } }
  const result = assessFinancialSafety('F', crossPeriod)
  assert.equal(result.asOf, '2025-12-31')
  assert.equal(result.interestCoverage, undefined, '2023 年的利息支出不得用于 2025 年的比率')
  assert.doesNotMatch(result.reasons.join(' '), /付息吃力|缓冲有限/, '缺失的分母不得产生付息结论')
})

test('a fiscal year end shifting a few days still matches the same period', () => {
  // 52/53-week calendars move the year end; a 3-day shift is the same fiscal year.
  const shifted: CompanyFacts = { facts: { 'us-gaap': {
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
      { start: '2024-09-30', end: '2025-09-27', val: 111_000_000_000, form: '10-K' },
    ] } },
    OperatingIncomeLoss: { units: { USD: [
      { start: '2024-09-30', end: '2025-09-28', val: 125_000_000_000, form: '10-K' },
    ] } },
    CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: '2025-09-27', val: 30_000_000_000 }] } },
  } } }
  const result = assessFinancialSafety('AAPL', shifted)
  assert.equal(result.rating, 'RESILIENT', '相差 1 天的财年末属同一期间')
  assert.equal(result.operatingCashFlow, 111_000_000_000)
})
