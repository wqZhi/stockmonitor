import { createHash } from 'node:crypto'

export const TREND_VALIDATION_COHORTS = Object.freeze([
  'TREND',
  'BASELINE_SMA20',
  'BASELINE_RS20',
] as const)

export const TREND_VALIDATION_HORIZONS = Object.freeze(['5D', '20D', '60D'] as const)

export type TrendValidationCohort = typeof TREND_VALIDATION_COHORTS[number]
export type TrendValidationHorizon = typeof TREND_VALIDATION_HORIZONS[number]
export type TrendOutcomeStatus = 'RESOLVED' | 'PENDING' | 'MISSING'

export interface TrendValidationOutcome {
  readonly status: TrendOutcomeStatus
  readonly stockReturn: number | null
  readonly spyReturn: number | null
  readonly excessReturn: number | null
}

export interface TrendValidationEpisode {
  readonly episodeId: string
  readonly symbol: string
  readonly outcomes: Readonly<Record<TrendValidationHorizon, TrendValidationOutcome>>
}

export interface TrendValidationCohortInput {
  readonly cohort: TrendValidationCohort
  readonly episodes: readonly TrendValidationEpisode[]
}

export interface TrendValidationCoverageInput {
  readonly from: string
  readonly to: string
  readonly completeSpySessions: number
  readonly expectedSpySessions: number
}

export interface TrendValidationReportInput {
  readonly coverage: TrendValidationCoverageInput
  readonly cohorts: readonly TrendValidationCohortInput[]
}

export interface TrendValidationDistribution {
  readonly median: number
  readonly p25: number
  readonly p75: number
}

export interface TrendValidationHorizonSummary {
  readonly resolved: number
  readonly pending: number
  readonly missing: number
  readonly total: number
  readonly coverage: number
  readonly stock: TrendValidationDistribution | null
  readonly spy: TrendValidationDistribution | null
  readonly excess: TrendValidationDistribution | null
}

export interface TrendValidationCohortSummary {
  readonly cohort: TrendValidationCohort
  readonly episodes: number
  readonly horizons: Readonly<Record<TrendValidationHorizon, TrendValidationHorizonSummary>>
  readonly symbolDistribution: readonly Readonly<{ symbol: string; episodes: number }>[]
}

export interface TrendValidationReport {
  readonly mode: 'SHADOW'
  readonly scope: 'PRICE_ONLY'
  readonly validation: 'UNVALIDATED'
  readonly status: 'READY_FOR_REVIEW' | 'INSUFFICIENT_SAMPLE'
  readonly coverage: Readonly<TrendValidationCoverageInput>
  readonly cohorts: readonly TrendValidationCohortSummary[]
  readonly limitations: readonly string[]
  readonly contentHash: string
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/
const MINIMUM_COMPLETE_SPY_SESSIONS = 504
const LIMITATIONS = Object.freeze([
  'Shadow research artifact; it does not send notifications or place orders.',
  'Price and volume history only; company fundamentals and industry supply facts are outside this report.',
  'Summary statistics are descriptive and remain unvalidated.',
])

export function buildTrendValidationReport(input: TrendValidationReportInput): TrendValidationReport {
  validateCoverage(input.coverage)
  const cohortsById = validateAndIndexCohorts(input.cohorts)
  const coverage = Object.freeze({ ...input.coverage })
  const cohorts = Object.freeze(TREND_VALIDATION_COHORTS.map((cohort) => (
    summarizeCohort(cohort, cohortsById.get(cohort)!.episodes)
  )))
  const body = {
    mode: 'SHADOW' as const,
    scope: 'PRICE_ONLY' as const,
    validation: 'UNVALIDATED' as const,
    status: coverage.completeSpySessions >= MINIMUM_COMPLETE_SPY_SESSIONS
      ? 'READY_FOR_REVIEW' as const
      : 'INSUFFICIENT_SAMPLE' as const,
    coverage,
    cohorts,
    limitations: LIMITATIONS,
  }
  const report = { ...body, contentHash: sha256(JSON.stringify(body)) }
  return deepFreeze(report)
}

function summarizeCohort(
  cohort: TrendValidationCohort,
  episodesInput: readonly TrendValidationEpisode[],
): TrendValidationCohortSummary {
  const episodes = [...episodesInput].sort((left, right) => (
    left.symbol.localeCompare(right.symbol) || left.episodeId.localeCompare(right.episodeId)
  ))
  const horizons = Object.fromEntries(TREND_VALIDATION_HORIZONS.map((horizon) => [
    horizon,
    summarizeHorizon(episodes.map((episode) => episode.outcomes[horizon])),
  ])) as unknown as Record<TrendValidationHorizon, TrendValidationHorizonSummary>
  const counts = new Map<string, number>()
  for (const episode of episodes) counts.set(episode.symbol, (counts.get(episode.symbol) ?? 0) + 1)
  const symbolDistribution = [...counts]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([symbol, episodeCount]) => Object.freeze({ symbol, episodes: episodeCount }))
  return deepFreeze({
    cohort,
    episodes: episodes.length,
    horizons,
    symbolDistribution,
  })
}

function summarizeHorizon(outcomes: readonly TrendValidationOutcome[]): TrendValidationHorizonSummary {
  const resolvedOutcomes = outcomes.filter((outcome) => outcome.status === 'RESOLVED')
  const resolved = resolvedOutcomes.length
  const pending = outcomes.filter((outcome) => outcome.status === 'PENDING').length
  const missing = outcomes.filter((outcome) => outcome.status === 'MISSING').length
  const total = outcomes.length
  return deepFreeze({
    resolved,
    pending,
    missing,
    total,
    coverage: total === 0 ? 0 : resolved / total,
    stock: distribution(resolvedOutcomes.map((outcome) => outcome.stockReturn as number)),
    spy: distribution(resolvedOutcomes.map((outcome) => outcome.spyReturn as number)),
    excess: distribution(resolvedOutcomes.map((outcome) => outcome.excessReturn as number)),
  })
}

function distribution(values: readonly number[]): TrendValidationDistribution | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  return Object.freeze({
    median: quantile(sorted, 0.5),
    p25: quantile(sorted, 0.25),
    p75: quantile(sorted, 0.75),
  })
}

function quantile(sorted: readonly number[], percentile: number): number {
  const position = (sorted.length - 1) * percentile
  const lowerIndex = Math.floor(position)
  const upperIndex = Math.ceil(position)
  const lower = sorted[lowerIndex]!
  const upper = sorted[upperIndex]!
  return round(lower + (upper - lower) * (position - lowerIndex))
}

function validateCoverage(coverage: TrendValidationCoverageInput): void {
  if (!validDate(coverage.from) || !validDate(coverage.to) || coverage.from > coverage.to) {
    throw new Error('coverage must use a valid ascending YYYY-MM-DD range')
  }
  for (const [name, value] of [
    ['completeSpySessions', coverage.completeSpySessions],
    ['expectedSpySessions', coverage.expectedSpySessions],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative safe integer`)
  }
  if (coverage.completeSpySessions > coverage.expectedSpySessions) {
    throw new Error('completeSpySessions cannot exceed expectedSpySessions')
  }
}

function validateAndIndexCohorts(
  cohorts: readonly TrendValidationCohortInput[],
): ReadonlyMap<TrendValidationCohort, TrendValidationCohortInput> {
  const indexed = new Map<TrendValidationCohort, TrendValidationCohortInput>()
  for (const cohort of cohorts) {
    if (!TREND_VALIDATION_COHORTS.includes(cohort.cohort)) throw new Error('unknown validation cohort')
    if (indexed.has(cohort.cohort)) throw new Error('validation report requires three required cohorts exactly once')
    validateEpisodes(cohort.episodes)
    indexed.set(cohort.cohort, cohort)
  }
  if (indexed.size !== TREND_VALIDATION_COHORTS.length
    || TREND_VALIDATION_COHORTS.some((cohort) => !indexed.has(cohort))) {
    throw new Error('validation report requires three required cohorts exactly once')
  }
  return indexed
}

function validateEpisodes(episodes: readonly TrendValidationEpisode[]): void {
  const episodeIds = new Set<string>()
  for (const episode of episodes) {
    if (!episode.episodeId.trim()) throw new Error('episodeId must be non-empty')
    if (episodeIds.has(episode.episodeId)) throw new Error('episodeId must be unique within a cohort')
    episodeIds.add(episode.episodeId)
    if (!SYMBOL_PATTERN.test(episode.symbol)) throw new Error('symbol must be a normalized ticker')
    for (const horizon of TREND_VALIDATION_HORIZONS) validateOutcome(episode.outcomes[horizon])
  }
}

function validateOutcome(outcome: TrendValidationOutcome | undefined): void {
  if (!outcome || !['RESOLVED', 'PENDING', 'MISSING'].includes(outcome.status)) {
    throw new Error('every horizon requires a valid outcome status')
  }
  const returns = [outcome.stockReturn, outcome.spyReturn, outcome.excessReturn]
  if (outcome.status === 'RESOLVED') {
    if (!returns.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      throw new Error('resolved outcomes require finite returns')
    }
    if (Math.abs((outcome.stockReturn as number) - (outcome.spyReturn as number)
      - (outcome.excessReturn as number)) > 1e-10) {
      throw new Error('excessReturn must equal stockReturn minus spyReturn')
    }
  } else if (returns.some((value) => value !== null)) {
    throw new Error('unresolved outcomes cannot contain returns')
  }
}

function validDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 1e12) / 1e12
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}
