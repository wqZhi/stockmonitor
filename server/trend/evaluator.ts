import type { MarketBar } from '../providers/types.ts'
import type { TrendEligibility, TrendEvaluation, TrendEvidence, TrendPhase } from './domain.ts'
import { freezeTrendEvaluation } from './domain.ts'
import {
  PRICE_TREND_RULES,
  TREND_RULE_VERSION,
  TREND_UNIVERSE_V1,
  hashTrendSnapshot,
} from './rules.ts'

export interface EvaluateTrendSessionInput {
  readonly symbol: string
  readonly candidate: readonly MarketBar[]
  readonly spy: readonly MarketBar[]
  readonly smh: readonly MarketBar[]
  readonly peers: Readonly<Record<string, readonly MarketBar[]>>
  /** Inclusive YYYY-MM-DD cutoff. Bars beyond this date can never affect the assessment. */
  readonly evaluatedThrough: string
  readonly previousPhase: TrendPhase
  readonly qualifyingStreak: number
}

interface AlignedSession {
  readonly date: string
  readonly candidate: MarketBar
  readonly spy: MarketBar
  readonly smh: MarketBar
}

export function evaluateTrendSession(input: EvaluateTrendSessionInput): TrendEvaluation {
  validateInput(input)
  const symbol = input.symbol.trim().toUpperCase()
  const candidate = completedBarsByDate(input.candidate, input.evaluatedThrough)
  const spy = completedBarsByDate(input.spy, input.evaluatedThrough)
  const smh = completedBarsByDate(input.smh, input.evaluatedThrough)
  const aligned = alignSessions(candidate, spy, smh)

  let eligibility: TrendEligibility
  if (!TREND_UNIVERSE_V1.candidates.includes(symbol)) {
    eligibility = ineligible('OUTSIDE_UNIVERSE', '标的不在 PRICE_TREND v1 固定候选池')
  } else if (candidate.size === 0) {
    eligibility = ineligible('MISSING_CANDIDATE', '缺少候选标的日线数据')
  } else if (spy.size === 0 || smh.size === 0) {
    eligibility = ineligible('MISSING_BENCHMARK', '缺少 SPY 或 SMH 基准数据')
  } else if (aligned.length < PRICE_TREND_RULES.minimumAlignedSessions) {
    eligibility = ineligible(
      'INSUFFICIENT_HISTORY',
      `至少需要 ${PRICE_TREND_RULES.minimumAlignedSessions} 个已完成且与 SPY/SMH 对齐的交易日`,
    )
  } else {
    eligibility = Object.freeze({ status: 'ELIGIBLE' })
  }

  if (eligibility.status === 'INELIGIBLE') {
    return buildEvaluation(input, symbol, eligibility, input.previousPhase, aligned.length, [])
  }

  const evidence = buildEvidence(aligned, input.peers, input.evaluatedThrough)
  const allPassed = evidence.every((item) => item.passed)
  const structure = evidence[0]!
  const phase = nextPhase(input.previousPhase, input.qualifyingStreak, allPassed, structure.metrics.priceToSlowAverage ?? 0)
  return buildEvaluation(input, symbol, eligibility, phase, aligned.length, evidence)
}

export const evaluatePriceTrend = evaluateTrendSession

function buildEvidence(
  sessions: readonly AlignedSession[],
  peerBars: Readonly<Record<string, readonly MarketBar[]>>,
  evaluatedThrough: string,
): readonly TrendEvidence[] {
  const candidate = sessions.map((item) => item.candidate)
  const spy = sessions.map((item) => item.spy)
  const smh = sessions.map((item) => item.smh)
  const latest = candidate.at(-1)!
  const fastAverage = mean(candidate.slice(-PRICE_TREND_RULES.structure.fastSessions).map((bar) => bar.close))
  const slowAverage = mean(candidate.slice(-PRICE_TREND_RULES.structure.slowSessions).map((bar) => bar.close))
  const priorFastEnd = candidate.length - PRICE_TREND_RULES.structure.slopeLookbackSessions
  const priorFastAverage = mean(candidate.slice(priorFastEnd - PRICE_TREND_RULES.structure.fastSessions, priorFastEnd).map((bar) => bar.close))
  const priceToSlowAverage = latest.close / slowAverage
  const structurePassed = latest.close > fastAverage && fastAverage > slowAverage && fastAverage > priorFastAverage

  const candidateReturn = periodReturnPct(candidate, PRICE_TREND_RULES.relativeStrength.lookbackSessions)
  const marketReturn = periodReturnPct(spy, PRICE_TREND_RULES.relativeStrength.lookbackSessions)
  const industryReturn = periodReturnPct(smh, PRICE_TREND_RULES.relativeStrength.lookbackSessions)
  const excessMarket = candidateReturn - marketReturn
  const excessIndustry = candidateReturn - industryReturn
  const relativeStrengthPassed = excessMarket > 0 && excessIndustry > 0

  const volumeWindow = candidate.slice(-PRICE_TREND_RULES.volume.lookbackSessions)
  const previousVolume = mean(candidate.slice(-(PRICE_TREND_RULES.volume.lookbackSessions + 1), -1).map((bar) => bar.volume))
  const relativeVolume = latest.volume / previousVolume
  const upVolume = volumeWindow.reduce((sum, bar, index) => {
    const previous = candidate[candidate.length - volumeWindow.length + index - 1]
    return sum + (previous && bar.close > previous.close ? bar.volume : 0)
  }, 0)
  const upVolumeShare = upVolume / volumeWindow.reduce((sum, bar) => sum + bar.volume, 0)
  const volumePassed = relativeVolume >= PRICE_TREND_RULES.volume.minimumRelativeVolume
    && upVolumeShare >= PRICE_TREND_RULES.volume.minimumUpVolumeShare

  const peerStates = Object.entries(peerBars)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, bars]) => [...completedBarsByDate(bars, evaluatedThrough).values()])
    .filter((bars) => bars.length >= PRICE_TREND_RULES.breadth.slowSessions && bars.at(-1)!.timestamp.slice(0, 10) === sessions.at(-1)!.date)
    .map((bars) => bars.at(-1)!.close > mean(bars.slice(-PRICE_TREND_RULES.breadth.slowSessions).map((bar) => bar.close)))
  const breadthShare = peerStates.length === 0 ? 0 : peerStates.filter(Boolean).length / peerStates.length
  const breadthPassed = peerStates.length >= PRICE_TREND_RULES.breadth.minimumPeers
    && breadthShare >= PRICE_TREND_RULES.breadth.minimumPassingShare

  return Object.freeze([
    evidence('STRUCTURE', structurePassed, { latestClose: latest.close, fastAverage, slowAverage, priceToSlowAverage }, 'A：收盘价、20 日均线、50 日均线与短期斜率'),
    evidence('RELATIVE_STRENGTH', relativeStrengthPassed, { candidateReturn20dPct: candidateReturn, excessMarket20dPct: excessMarket, excessIndustry20dPct: excessIndustry }, 'B：20 日收益同时强于 SPY 与 SMH'),
    evidence('VOLUME', volumePassed, { relativeVolume20d: relativeVolume, upVolumeShare20d: upVolumeShare }, 'C：成交量水平与上涨日成交量占比'),
    evidence('BREADTH', breadthPassed, { eligiblePeers: peerStates.length, passingShare: breadthShare }, 'D：同业标的位于 50 日均线上方的比例'),
  ])
}

function nextPhase(previous: TrendPhase, streak: number, allPassed: boolean, priceToSlowAverage: number): TrendPhase {
  if (previous === 'FADED') return 'FADED'
  if (!allPassed) return previous === 'CONFIRMED' || previous === 'EXTENDED' ? 'FADED' : 'FORMING'
  if (previous === 'EXTENDED') return 'EXTENDED'
  if (previous === 'CONFIRMED') {
    return priceToSlowAverage >= PRICE_TREND_RULES.extension.minimumPriceToSlowAverage ? 'EXTENDED' : 'CONFIRMED'
  }
  return streak >= PRICE_TREND_RULES.confirmationSessions ? 'CONFIRMED' : 'FORMING'
}

function buildEvaluation(
  input: EvaluateTrendSessionInput,
  symbol: string,
  eligibility: TrendEligibility,
  phase: TrendPhase,
  alignedSessions: number,
  evidenceItems: readonly TrendEvidence[],
): TrendEvaluation {
  const snapshot = {
    symbol,
    asOfDate: input.evaluatedThrough,
    eligibility,
    phase,
    alignedSessions,
    evidence: evidenceItems,
    ruleVersion: TREND_RULE_VERSION,
    manifestVersion: TREND_UNIVERSE_V1.version,
  }
  return freezeTrendEvaluation({ ...snapshot, snapshotHash: hashTrendSnapshot(snapshot) })
}

function completedBarsByDate(bars: readonly MarketBar[], cutoff: string): ReadonlyMap<string, MarketBar> {
  const sorted = bars
    .filter((bar) => validBar(bar) && bar.timestamp.slice(0, 10) <= cutoff)
    .slice()
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  return new Map(sorted.map((bar) => [bar.timestamp.slice(0, 10), bar]))
}

function alignSessions(
  candidate: ReadonlyMap<string, MarketBar>,
  spy: ReadonlyMap<string, MarketBar>,
  smh: ReadonlyMap<string, MarketBar>,
): readonly AlignedSession[] {
  return [...candidate.entries()]
    .filter(([date]) => spy.has(date) && smh.has(date))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, bar]) => ({ date, candidate: bar, spy: spy.get(date)!, smh: smh.get(date)! }))
}

function evidence(
  dimension: TrendEvidence['dimension'], passed: boolean, metrics: Record<string, number>, explanation: string,
): TrendEvidence {
  return Object.freeze({ dimension, passed, metrics: Object.freeze(metrics), explanation })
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
    && [bar.open, bar.high, bar.low, bar.close, bar.volume].every((value) => Number.isFinite(value) && value > 0)
}

function ineligible(code: Exclude<TrendEligibility, { status: 'ELIGIBLE' }>['code'], message: string): TrendEligibility {
  return Object.freeze({ status: 'INELIGIBLE', code, message })
}

function validateInput(input: EvaluateTrendSessionInput): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.evaluatedThrough)) throw new Error('evaluatedThrough must be YYYY-MM-DD')
  if (!Number.isInteger(input.qualifyingStreak) || input.qualifyingStreak < 0) throw new Error('qualifyingStreak must be a non-negative integer')
  if (!input.symbol.trim()) throw new Error('symbol is required')
}
