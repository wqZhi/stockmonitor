import type { MarketBar } from '../providers/types.ts'
import { getNyseTradingDay } from '../market/nyse-calendar.ts'
import { TREND_UNIVERSE_V1, stableHash } from './rules.ts'

export const BASELINE_RULE_VERSION = 'naive-trend-baselines-v1' as const
export const BASELINE_MANIFEST_VERSION = 'naive-trend-baseline-universe-v1' as const
export const BASELINE_MINIMUM_ALIGNED_SESSIONS = 65 as const

export type BaselineKind = 'CLOSE_ABOVE_SMA20' | 'POSITIVE_RS20_VS_SPY'
export type BaselineTransition = 'OPEN' | 'CLOSE' | 'NONE'

export type BaselineStateSnapshot = Readonly<Record<BaselineKind, boolean>>

export type BaselineEligibility =
  | Readonly<{ status: 'ELIGIBLE' }>
  | Readonly<{
    status: 'INELIGIBLE'
    code: 'OUTSIDE_UNIVERSE' | 'MISSING_CANDIDATE' | 'MISSING_SPY' | 'INSUFFICIENT_HISTORY'
    message: string
  }>

export interface BaselineSignal {
  readonly kind: BaselineKind
  readonly active: boolean
  readonly transition: BaselineTransition
  readonly metrics: Readonly<Record<string, number>>
}

export interface NaiveBaselineEvaluation {
  readonly symbol: string
  readonly asOfDate: string
  readonly eligibility: BaselineEligibility
  readonly alignedSessions: number
  readonly signals: readonly BaselineSignal[]
  readonly ruleVersion: typeof BASELINE_RULE_VERSION
  readonly manifestVersion: typeof BASELINE_MANIFEST_VERSION
  readonly snapshotHash: string
}

export interface EvaluateNaiveBaselinesInput {
  readonly symbol: string
  readonly candidate: readonly MarketBar[]
  readonly spy: readonly MarketBar[]
  /** Inclusive YYYY-MM-DD cutoff. Bars after it are excluded before alignment and calculation. */
  readonly evaluatedThrough: string
  readonly previous: BaselineStateSnapshot
}

interface AlignedSession {
  readonly candidate: MarketBar
  readonly spy: MarketBar
}

export function evaluateNaiveBaselines(input: EvaluateNaiveBaselinesInput): NaiveBaselineEvaluation {
  validateInput(input)
  const symbol = input.symbol.trim().toUpperCase()
  const candidate = completedBarsByDate(input.candidate, input.evaluatedThrough)
  const spy = completedBarsByDate(input.spy, input.evaluatedThrough)
  const aligned = alignSessions(candidate, spy)
  const eligibility = determineEligibility(symbol, candidate.size, spy.size, aligned.length)
  const signals = eligibility.status === 'ELIGIBLE'
    ? evaluateSignals(aligned, input.previous)
    : Object.freeze([])
  const snapshot = {
    symbol,
    asOfDate: input.evaluatedThrough,
    eligibility,
    alignedSessions: aligned.length,
    signals,
    ruleVersion: BASELINE_RULE_VERSION,
    manifestVersion: BASELINE_MANIFEST_VERSION,
  }
  return deepFreeze({ ...snapshot, snapshotHash: stableHash(snapshot) })
}

function determineEligibility(
  symbol: string,
  candidateSessions: number,
  spySessions: number,
  alignedSessions: number,
): BaselineEligibility {
  if (!TREND_UNIVERSE_V1.candidates.includes(symbol)) {
    return ineligible('OUTSIDE_UNIVERSE', '标的不在 PRICE_TREND v1 固定候选池')
  }
  if (candidateSessions === 0) return ineligible('MISSING_CANDIDATE', '缺少候选标的日线数据')
  if (spySessions === 0) return ineligible('MISSING_SPY', '缺少 SPY 基准日线数据')
  if (alignedSessions < BASELINE_MINIMUM_ALIGNED_SESSIONS) {
    return ineligible('INSUFFICIENT_HISTORY', '至少需要 65 个与 SPY 对齐的已完成交易日')
  }
  return Object.freeze({ status: 'ELIGIBLE' })
}

function evaluateSignals(
  sessions: readonly AlignedSession[],
  previous: BaselineStateSnapshot,
): readonly BaselineSignal[] {
  const candidate = sessions.map((session) => session.candidate)
  const spy = sessions.map((session) => session.spy)
  const latestClose = candidate.at(-1)!.close
  const sma20 = mean(candidate.slice(-20).map((item) => item.close))
  const candidateReturn20dPct = periodReturnPct(candidate, 20)
  const spyReturn20dPct = periodReturnPct(spy, 20)
  const relativeStrength20dPct = candidateReturn20dPct - spyReturn20dPct

  return Object.freeze([
    signal('CLOSE_ABOVE_SMA20', latestClose > sma20, previous.CLOSE_ABOVE_SMA20, {
      latestClose,
      sma20,
    }),
    signal('POSITIVE_RS20_VS_SPY', relativeStrength20dPct > 0, previous.POSITIVE_RS20_VS_SPY, {
      candidateReturn20dPct,
      spyReturn20dPct,
      relativeStrength20dPct,
    }),
  ])
}

function signal(
  kind: BaselineKind,
  active: boolean,
  wasActive: boolean,
  metrics: Record<string, number>,
): BaselineSignal {
  const transition: BaselineTransition = active === wasActive ? 'NONE' : active ? 'OPEN' : 'CLOSE'
  return Object.freeze({ kind, active, transition, metrics: Object.freeze(metrics) })
}

function completedBarsByDate(bars: readonly MarketBar[], cutoff: string): ReadonlyMap<string, MarketBar> {
  const sorted = bars
    .filter((item) => validBar(item) && item.timestamp.slice(0, 10) <= cutoff
      && isObservedTradingSession(item.timestamp.slice(0, 10)))
    .slice()
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  return new Map(sorted.map((item) => [item.timestamp.slice(0, 10), item]))
}

function isObservedTradingSession(date: string): boolean {
  const calendar = getNyseTradingDay(date)
  if (calendar.status !== 'UNKNOWN') return calendar.status === 'OPEN'
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay()
  // Historical validation predates the bounded live calendar; an actual weekday SPY bar is the session record.
  return weekday !== 0 && weekday !== 6
}

function alignSessions(
  candidate: ReadonlyMap<string, MarketBar>,
  spy: ReadonlyMap<string, MarketBar>,
): readonly AlignedSession[] {
  return [...candidate.entries()]
    .filter(([date]) => spy.has(date))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, candidateBar]) => Object.freeze({ candidate: candidateBar, spy: spy.get(date)! }))
}

function periodReturnPct(bars: readonly MarketBar[], sessions: number): number {
  const latest = bars.at(-1)!.close
  const base = bars[bars.length - sessions - 1]!.close
  return ((latest / base) - 1) * 100
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function validBar(bar: MarketBar): boolean {
  return /^\d{4}-\d{2}-\d{2}T/.test(bar.timestamp)
    && [bar.open, bar.high, bar.low, bar.close, bar.volume]
      .every((value) => Number.isFinite(value) && value > 0)
}

function ineligible(
  code: Exclude<BaselineEligibility, { status: 'ELIGIBLE' }>['code'],
  message: string,
): BaselineEligibility {
  return Object.freeze({ status: 'INELIGIBLE', code, message })
}

function validateInput(input: EvaluateNaiveBaselinesInput): void {
  if (!input.symbol.trim()) throw new Error('symbol is required')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.evaluatedThrough)) {
    throw new Error('evaluatedThrough must be YYYY-MM-DD')
  }
  if (typeof input.previous.CLOSE_ABOVE_SMA20 !== 'boolean'
    || typeof input.previous.POSITIVE_RS20_VS_SPY !== 'boolean') {
    throw new Error('previous baseline states must be boolean')
  }
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}
