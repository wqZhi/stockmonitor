import type { RegimeType } from '../../src/data/regime.ts'
import type { ForwardHorizon } from './research-outcomes.ts'

export type ResearchDisplayStatus = 'RESEARCHING' | 'DESCRIPTIVE'
export type SensitivityCohort = 'RS_NON_NEGATIVE' | 'RS_GE_5' | 'RV_GE_1' | 'RV_GE_1_2'

export interface MatureResearchSample {
  readonly observationId: number
  readonly regimeName: string
  readonly relativeStrength20dPct: number
  readonly relativeVolume20d: number
  readonly horizon: ForwardHorizon
  readonly stockReturnPct: number
  readonly spyReturnPct: number
  readonly excessReturnPct: number
  readonly ruleVersion: string
}

export interface ResearchStats {
  readonly meanStockReturnPct: number
  readonly medianStockReturnPct: number
  readonly positiveReturnRatePct: number
  readonly meanSpyReturnPct: number
  readonly meanExcessReturnPct: number
}

export type SummaryRow<T extends object> = Readonly<T & {
  sampleCount: number
  displayStatus: ResearchDisplayStatus
  stats?: ResearchStats
}>

export interface SingleStockResearchSummary {
  readonly symbol: string
  readonly ruleVersion: string
  readonly horizons: readonly SummaryRow<{ readonly horizon: ForwardHorizon }>[]
  readonly regimes: readonly SummaryRow<{ readonly regime: RegimeType; readonly horizon: ForwardHorizon }>[]
  readonly sensitivity: readonly SummaryRow<{
    readonly cohort: SensitivityCohort
    readonly label: string
    readonly horizon: ForwardHorizon
  }>[]
}

const HORIZONS = Object.freeze([5, 20] as const)
const COHORTS = Object.freeze([
  { cohort: 'RS_NON_NEGATIVE', label: '20日相对强弱 ≥ 0%', matches: (sample: MatureResearchSample) => sample.relativeStrength20dPct >= 0 },
  { cohort: 'RS_GE_5', label: '20日相对强弱 ≥ 5%', matches: (sample: MatureResearchSample) => sample.relativeStrength20dPct >= 5 },
  { cohort: 'RV_GE_1', label: '相对成交量 ≥ 1.0×', matches: (sample: MatureResearchSample) => sample.relativeVolume20d >= 1 },
  { cohort: 'RV_GE_1_2', label: '相对成交量 ≥ 1.2×', matches: (sample: MatureResearchSample) => sample.relativeVolume20d >= 1.2 },
] as const)

export function summarizeSingleStockResearch(input: {
  readonly symbol: string
  readonly ruleVersion: string
  readonly samples: readonly MatureResearchSample[]
}): SingleStockResearchSummary {
  const samples = input.samples.filter((sample) => sample.ruleVersion === input.ruleVersion)
  const regimes = [...new Set(samples.map((sample) => sample.regimeName))]
    .filter(isRegimeType)
    .sort()

  return Object.freeze({
    symbol: input.symbol,
    ruleVersion: input.ruleVersion,
    horizons: Object.freeze(HORIZONS.map((horizon) => buildRow({ horizon }, samples.filter((sample) => sample.horizon === horizon)))),
    regimes: Object.freeze(regimes.flatMap((regime) => HORIZONS.map((horizon) => buildRow(
      { regime, horizon },
      samples.filter((sample) => sample.regimeName === regime && sample.horizon === horizon),
    )))),
    sensitivity: Object.freeze(COHORTS.flatMap(({ cohort, label, matches }) => HORIZONS.map((horizon) => buildRow(
      { cohort, label, horizon },
      samples.filter((sample) => sample.horizon === horizon && matches(sample)),
    )))),
  })
}

function buildRow<T extends object>(identity: T, samples: readonly MatureResearchSample[]): SummaryRow<T> {
  const base = { ...identity, sampleCount: samples.length }
  if (samples.length < 20) return Object.freeze({ ...base, displayStatus: 'RESEARCHING' })
  return Object.freeze({ ...base, displayStatus: 'DESCRIPTIVE', stats: buildStats(samples) })
}

function buildStats(samples: readonly MatureResearchSample[]): ResearchStats {
  const sortedStockReturns = samples.map((sample) => sample.stockReturnPct).sort((left, right) => left - right)
  const middle = sortedStockReturns.length / 2
  const median = sortedStockReturns.length % 2 === 0
    ? ((sortedStockReturns[middle - 1] ?? 0) + (sortedStockReturns[middle] ?? 0)) / 2
    : (sortedStockReturns[Math.floor(middle)] ?? 0)
  return Object.freeze({
    meanStockReturnPct: mean(samples.map((sample) => sample.stockReturnPct)),
    medianStockReturnPct: round(median, 2),
    positiveReturnRatePct: round((samples.filter((sample) => sample.stockReturnPct > 0).length / samples.length) * 100, 2),
    meanSpyReturnPct: mean(samples.map((sample) => sample.spyReturnPct)),
    meanExcessReturnPct: mean(samples.map((sample) => sample.excessReturnPct)),
  })
}

function mean(values: readonly number[]): number {
  return round(values.reduce((sum, value) => sum + value, 0) / values.length, 2)
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round((value + Number.EPSILON) * scale) / scale
}

function isRegimeType(value: string): value is RegimeType {
  return ['UPTREND', 'DOWNTREND', 'RANGE_BOUND', 'HIGH_VOL_RISK_OFF', 'LOW_VOL_CROWDED', 'EVENT_WINDOW', 'UNCERTAIN'].includes(value)
}
