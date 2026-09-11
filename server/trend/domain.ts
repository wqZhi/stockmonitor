export type TrendPhase = 'FORMING' | 'CONFIRMED' | 'EXTENDED' | 'FADED'

export type TrendEligibilityCode =
  | 'OUTSIDE_UNIVERSE'
  | 'MISSING_CANDIDATE'
  | 'MISSING_BENCHMARK'
  | 'INSUFFICIENT_HISTORY'

export type TrendEligibility =
  | Readonly<{ status: 'ELIGIBLE' }>
  | Readonly<{ status: 'INELIGIBLE'; code: TrendEligibilityCode; message: string }>

export type TrendDimension = 'STRUCTURE' | 'RELATIVE_STRENGTH' | 'VOLUME' | 'BREADTH'

export interface TrendEvidence {
  readonly dimension: TrendDimension
  readonly passed: boolean
  readonly metrics: Readonly<Record<string, number>>
  readonly explanation: string
}

export interface TrendEvaluation {
  readonly symbol: string
  readonly asOfDate: string
  readonly eligibility: TrendEligibility
  readonly phase: TrendPhase
  readonly alignedSessions: number
  readonly evidence: readonly TrendEvidence[]
  readonly ruleVersion: string
  readonly manifestVersion: string
  readonly snapshotHash: string
}

export function freezeTrendEvaluation(value: TrendEvaluation): TrendEvaluation {
  return deepFreeze(value)
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}
