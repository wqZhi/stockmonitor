/**
 * Financial survivability from SEC XBRL company facts.
 *
 * Answers exactly one question: **could this company go to zero?** A -57% chart looks
 * the same whether it is a cyclical trough that recovers or a balance sheet unwinding,
 * and the drawdown decomposition cannot tell them apart either — a whole sector can
 * decline while one of its members is quietly insolvent. Without this check, a
 * drawdown-triggered grid averages down into the ones that never come back.
 *
 * Deliberately limited to four readings. Valuation, growth, margins and trend belong to
 * the full XBRL normalization phase; adding them here is what turns two days of work
 * into two months. Missing or unusable tags fail closed as INSUFFICIENT_DATA — a
 * company whose filings we cannot read is never reported as safe.
 */

export type SafetyRating = 'RESILIENT' | 'MODERATE' | 'HIGH_RISK' | 'INSUFFICIENT_DATA'

export interface FinancialSafety {
  readonly symbol: string
  readonly rating: SafetyRating
  readonly reasons: readonly string[]
  readonly asOf?: string
  readonly operatingCashFlow?: number
  readonly netDebtToEbitda?: number
  readonly interestCoverage?: number
  readonly cashToShortTermDebt?: number
  readonly missing?: readonly string[]
}

export interface SafetyThresholds {
  readonly leveragedNetDebtToEbitda: number
  readonly severeNetDebtToEbitda: number
  readonly strainedInterestCoverage: number
  readonly severeInterestCoverage: number
  readonly tightCashToShortTermDebt: number
}

/**
 * Conventional credit-analysis rules of thumb, not values fitted to any sample here.
 * They are still unvalidated for this use: treat the rating as a gate on adding to a
 * position, never as a claim about default probability.
 */
export const DEFAULT_SAFETY_THRESHOLDS: SafetyThresholds = {
  leveragedNetDebtToEbitda: 4,
  severeNetDebtToEbitda: 6,
  strainedInterestCoverage: 3,
  severeInterestCoverage: 1.5,
  tightCashToShortTermDebt: 1,
}

export interface XbrlEntry {
  readonly start?: string
  readonly end?: string
  readonly val?: unknown
  readonly form?: string
  readonly filed?: string
}

export interface CompanyFacts {
  readonly cik?: unknown
  readonly entityName?: unknown
  readonly facts?: Record<string, Record<string, { units?: Record<string, readonly XbrlEntry[]> }>>
}

/**
 * Tag aliases. The same concept is filed under different names by different companies
 * and by the same company across accounting-standard changes, so each reading resolves
 * through an ordered list and takes the first that yields a usable value.
 */
const TAGS = {
  operatingCashFlow: [
    'NetCashProvidedByUsedInOperatingActivities',
    'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
  ],
  operatingIncome: ['OperatingIncomeLoss'],
  depreciation: [
    'DepreciationDepletionAndAmortization',
    'DepreciationAmortizationAndAccretionNet',
    'DepreciationAndAmortization',
  ],
  interestExpense: ['InterestExpense', 'InterestExpenseDebt', 'InterestExpenseNonoperating'],
  cash: [
    'CashAndCashEquivalentsAtCarryingValue',
    'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
  ],
  shortTermDebt: ['DebtCurrent', 'LongTermDebtCurrent', 'ShortTermBorrowings'],
  longTermDebt: ['LongTermDebtNoncurrent', 'LongTermDebt'],
} as const

const MIN_ANNUAL_DAYS = 340
const MAX_ANNUAL_DAYS = 400
const DAY_MS = 24 * 60 * 60 * 1_000

function entriesFor(facts: CompanyFacts, tag: string): readonly XbrlEntry[] {
  for (const taxonomy of Object.values(facts.facts ?? {})) {
    const units = taxonomy[tag]?.units
    if (units?.USD) return units.USD
  }
  return []
}

function isUsable(entry: XbrlEntry): boolean {
  return typeof entry.val === 'number' && Number.isFinite(entry.val) && typeof entry.end === 'string'
}

/** Balance-sheet readings: instants carry `end` but no `start`. */
function instantEntries(facts: CompanyFacts, tag: string): readonly XbrlEntry[] {
  return entriesFor(facts, tag).filter((entry) => isUsable(entry) && entry.start === undefined)
}

/**
 * Full-year readings. Quarterly durations are rejected rather than annualized: a single
 * quarter multiplied by four misstates any seasonal business, and a wrong ratio is worse
 * than an absent one.
 */
function annualEntries(facts: CompanyFacts, tag: string): readonly XbrlEntry[] {
  return entriesFor(facts, tag).filter((entry) => {
    if (!isUsable(entry) || typeof entry.start !== 'string') return false
    const days = (Date.parse(entry.end as string) - Date.parse(entry.start)) / DAY_MS
    return Number.isFinite(days) && days >= MIN_ANNUAL_DAYS && days <= MAX_ANNUAL_DAYS
  })
}

/** The latest fiscal year in which every reading the rating depends on is reported. */
function resolveAnchorPeriod(facts: CompanyFacts): string | undefined {
  const ends = new Set<string>()
  for (const tag of TAGS.operatingCashFlow) for (const entry of annualEntries(facts, tag)) ends.add(entry.end as string)
  const ordered = [...ends].sort((a, b) => Date.parse(b) - Date.parse(a))
  return ordered.find((end) =>
    annualAt(facts, TAGS.operatingIncome, end) !== undefined
    && instantAt(facts, TAGS.cash, end) !== undefined)
    ?? ordered[0]
}

/** Latest period end; among equal ends, the most recently filed restatement wins. */
function pickLatest(entries: readonly XbrlEntry[]): XbrlEntry | undefined {
  return [...entries].sort((a, b) => {
    const byEnd = Date.parse(a.end as string) - Date.parse(b.end as string)
    if (byEnd !== 0) return byEnd
    return Date.parse(a.filed ?? '1970-01-01') - Date.parse(b.filed ?? '1970-01-01')
  }).at(-1)
}

/**
 * Fiscal-year ends drift by a few days under 52/53-week calendars, so periods are
 * matched within a window rather than by exact date.
 */
const PERIOD_MATCH_DAYS = 10

function matchesPeriod(end: string | undefined, anchor: string): boolean {
  if (typeof end !== 'string') return false
  return Math.abs(Date.parse(end) - Date.parse(anchor)) <= PERIOD_MATCH_DAYS * DAY_MS
}

/**
 * A reading from one specific fiscal period.
 *
 * Every ratio must be built from a single period. Letting each tag pick its own latest
 * value silently divides one year's numerator by another year's denominator — Ford's
 * 2025 operating loss over its 2023 interest expense produced a coverage of -1.2x for a
 * company generating $21B of operating cash. A missing denominator must leave the ratio
 * undefined, never reach back to an older year to fill the gap.
 */
function annualAt(facts: CompanyFacts, tags: readonly string[], anchor: string): number | undefined {
  for (const tag of tags) {
    const matched = pickLatest(annualEntries(facts, tag).filter((entry) => matchesPeriod(entry.end, anchor)))
    if (matched) return matched.val as number
  }
  return undefined
}

function instantAt(facts: CompanyFacts, tags: readonly string[], anchor: string): number | undefined {
  for (const tag of tags) {
    const matched = pickLatest(instantEntries(facts, tag).filter((entry) => matchesPeriod(entry.end, anchor)))
    if (matched) return matched.val as number
  }
  return undefined
}

export function assessFinancialSafety(
  symbol: string,
  facts: CompanyFacts,
  thresholds: SafetyThresholds = DEFAULT_SAFETY_THRESHOLDS,
): FinancialSafety {
  const anchor = resolveAnchorPeriod(facts)
  if (anchor === undefined) {
    // No period can be anchored at all. Report which core readings are absent anywhere
    // in the filings rather than only the one that blocked anchoring.
    const absent = [
      TAGS.operatingCashFlow.some((tag) => annualEntries(facts, tag).length > 0) ? undefined : '经营现金流',
      TAGS.operatingIncome.some((tag) => annualEntries(facts, tag).length > 0) ? undefined : '营业利润',
      TAGS.cash.some((tag) => instantEntries(facts, tag).length > 0) ? undefined : '现金',
    ].filter((label): label is string => label !== undefined)
    return {
      symbol, rating: 'INSUFFICIENT_DATA', missing: absent,
      reasons: [`缺少 ${absent.join('、')}，无法评估偿付能力（银行与 REITs 的财务结构不适用这四项）`],
    }
  }

  const operatingCashFlow = annualAt(facts, TAGS.operatingCashFlow, anchor)
  const operatingIncome = annualAt(facts, TAGS.operatingIncome, anchor)
  const depreciation = annualAt(facts, TAGS.depreciation, anchor)
  const interestExpense = annualAt(facts, TAGS.interestExpense, anchor)
  const cash = instantAt(facts, TAGS.cash, anchor)
  const shortTermDebt = instantAt(facts, TAGS.shortTermDebt, anchor)
  const longTermDebt = instantAt(facts, TAGS.longTermDebt, anchor)

  const missing: string[] = []
  if (operatingCashFlow === undefined) missing.push('经营现金流')
  if (operatingIncome === undefined) missing.push('营业利润')
  if (cash === undefined) missing.push('现金')

  // Operating cash flow alone cannot carry the rating, but without it there is no
  // survivability read at all. Banks and REITs commonly land here — correctly so,
  // because these four ratios do not describe their balance sheets.
  if (operatingCashFlow === undefined || operatingIncome === undefined || cash === undefined) {
    return {
      symbol, rating: 'INSUFFICIENT_DATA', missing, asOf: anchor,
      reasons: [`缺少 ${missing.join('、')}，无法评估偿付能力（银行与 REITs 的财务结构不适用这四项）`],
    }
  }

  // Absent debt tags mean no reported debt, which is a strong balance sheet, not a gap.
  const shortDebt = shortTermDebt ?? 0
  const totalDebt = shortDebt + (longTermDebt ?? 0)
  const netDebt = totalDebt - cash
  const ebitda = operatingIncome + (depreciation ?? 0)

  const netDebtToEbitda = netDebt <= 0 ? 0 : ebitda > 0 ? round(netDebt / ebitda) : undefined
  const interestCoverage = interestExpense === undefined || interestExpense <= 0
    ? undefined
    : round(operatingIncome / interestExpense)
  const cashToShortTermDebt = shortDebt <= 0 ? undefined : round(cash / shortDebt)

  const reasons: string[] = []
  let severe = false
  let moderate = false

  if (operatingCashFlow <= 0) {
    severe = true
    reasons.push(`经营现金流为负（${formatUsd(operatingCashFlow)}），靠外部融资维持`)
  }
  if (netDebtToEbitda === undefined && netDebt > 0) {
    severe = true
    reasons.push('有净负债但 EBITDA 非正，无法自我偿债')
  } else if (netDebtToEbitda !== undefined && netDebtToEbitda >= thresholds.severeNetDebtToEbitda) {
    severe = true
    reasons.push(`净负债/EBITDA ${netDebtToEbitda}x，杠杆极高`)
  } else if (netDebtToEbitda !== undefined && netDebtToEbitda >= thresholds.leveragedNetDebtToEbitda) {
    moderate = true
    reasons.push(`净负债/EBITDA ${netDebtToEbitda}x，杠杆偏高`)
  }
  if (interestCoverage !== undefined && interestCoverage < thresholds.severeInterestCoverage) {
    severe = true
    reasons.push(`利息保障 ${interestCoverage}x，付息吃力`)
  } else if (interestCoverage !== undefined && interestCoverage < thresholds.strainedInterestCoverage) {
    moderate = true
    reasons.push(`利息保障 ${interestCoverage}x，缓冲有限`)
  }
  if (cashToShortTermDebt !== undefined && cashToShortTermDebt < thresholds.tightCashToShortTermDebt) {
    moderate = true
    reasons.push(`现金/短期债务 ${cashToShortTermDebt}x，短期流动性偏紧`)
  }

  if (reasons.length === 0) reasons.push('经营现金流为正，杠杆与付息能力均在常规区间')

  return {
    symbol,
    rating: severe ? 'HIGH_RISK' : moderate ? 'MODERATE' : 'RESILIENT',
    reasons,
    asOf: anchor,
    operatingCashFlow,
    netDebtToEbitda,
    interestCoverage,
    cashToShortTermDebt,
  }
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function formatUsd(value: number): string {
  const billions = value / 1_000_000_000
  return Math.abs(billions) >= 1 ? `${round(billions)}B` : `${round(value / 1_000_000)}M`
}
