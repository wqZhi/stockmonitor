import type { BarsBySymbol } from '../providers/types.ts'
import { evaluateTrendSession } from './evaluator.ts'
import type { TrendRunStore } from './runner.ts'
import { TREND_RULE_VERSION, TREND_UNIVERSE_V1 } from './rules.ts'

export interface TrendReplayResult {
  readonly status: 'COMPLETED' | 'DEGRADED'
  readonly from: string
  readonly to: string
  readonly sessionsSeen: number
  readonly sessionsCompleted: number
  readonly sessionsSkipped: number
  readonly sessionsFailed: number
  readonly observations: number
  readonly episodesChanged: number
  readonly outcomesResolved: number
}

export function replayTrendHistory(input: Readonly<{
  store: TrendRunStore
  bars: BarsBySymbol
  from: string
  to: string
}>): TrendReplayResult {
  validateDateRange(input.from, input.to)
  const sessionDates = Object.freeze([...new Set((input.bars.SPY ?? [])
    .map((bar) => bar.timestamp.slice(0, 10))
    .filter((date) => date >= input.from && date <= input.to))].sort())
  const peers = Object.freeze(Object.fromEntries(
    TREND_UNIVERSE_V1.candidates.map((symbol) => [symbol, input.bars[symbol] ?? Object.freeze([])]),
  ))
  const providerWatermark = latestWatermark(input.bars, input.to)
  let sessionsCompleted = 0
  let sessionsSkipped = 0
  let sessionsFailed = 0
  let observations = 0
  let episodesChanged = 0
  let outcomesResolved = 0

  for (const runDate of sessionDates) {
    const recordedAt = `${runDate}T23:59:00.000Z`
    let claim
    try {
      claim = input.store.claimRun({
        runDate,
        startedAt: recordedAt,
        ruleVersion: TREND_RULE_VERSION,
        universeVersion: TREND_UNIVERSE_V1.version,
      })
    } catch {
      sessionsFailed += 1
      continue
    }
    if (claim.state !== 'CLAIMED') {
      sessionsSkipped += 1
      continue
    }
    try {
      const evaluations = Object.freeze(TREND_UNIVERSE_V1.candidates.map((symbol) => {
        const previous = input.store.previousState(symbol)
        return evaluateTrendSession({
          symbol,
          candidate: input.bars[symbol] ?? Object.freeze([]),
          spy: input.bars.SPY ?? Object.freeze([]),
          smh: input.bars.SMH ?? Object.freeze([]),
          peers,
          evaluatedThrough: runDate,
          previousPhase: previous.previousPhase ?? 'FORMING',
          qualifyingStreak: previous.qualifyingStreak,
        })
      }))
      const counts = input.store.publish({
        runId: claim.runId,
        runDate,
        collectedAt: recordedAt,
        providerWatermark,
        bars: input.bars,
        evaluations,
      })
      outcomesResolved += input.store.resolveOutcomes({
        bars: input.bars,
        asOfDate: runDate,
        resolvedAt: recordedAt,
      })
      input.store.completeRun({ runId: claim.runId, completedAt: recordedAt, ...counts })
      sessionsCompleted += 1
      observations += counts.observations
      episodesChanged += counts.episodesChanged
    } catch {
      sessionsFailed += 1
      try { input.store.failRun({ runId: claim.runId, failedAt: recordedAt, errorCode: 'PUBLISH_FAILED' }) } catch { /* safe replay summary */ }
    }
  }
  if (sessionsSkipped > 0) {
    outcomesResolved += input.store.resolveOutcomes({
      bars: input.bars,
      asOfDate: input.to,
      resolvedAt: `${input.to}T23:59:00.000Z`,
    })
  }
  return Object.freeze({
    status: sessionsFailed > 0 ? 'DEGRADED' : 'COMPLETED',
    from: input.from,
    to: input.to,
    sessionsSeen: sessionDates.length,
    sessionsCompleted,
    sessionsSkipped,
    sessionsFailed,
    observations,
    episodesChanged,
    outcomesResolved,
  })
}

function latestWatermark(bars: BarsBySymbol, cutoff: string): string | null {
  return Object.values(bars)
    .flatMap((series) => series.map((bar) => bar.timestamp))
    .filter((timestamp) => timestamp.slice(0, 10) <= cutoff)
    .sort()
    .at(-1) ?? null
}

function validateDateRange(from: string, to: string): void {
  const pattern = /^\d{4}-\d{2}-\d{2}$/
  if (!pattern.test(from) || !pattern.test(to)
    || Number.isNaN(Date.parse(`${from}T00:00:00.000Z`))
    || Number.isNaN(Date.parse(`${to}T00:00:00.000Z`))
    || from > to) throw new Error('replay range must be valid ascending YYYY-MM-DD dates')
}
