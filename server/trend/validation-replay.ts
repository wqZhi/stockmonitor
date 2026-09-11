import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { getNyseTradingDay } from '../market/nyse-calendar.ts'
import {
  BASELINE_RULE_VERSION,
  evaluateNaiveBaselines,
  type BaselineKind,
  type BaselineStateSnapshot,
} from './baselines.ts'
import { resolveTrendOutcomes, type TrendForwardOutcome } from './outcomes.ts'
import { stableHash, TREND_UNIVERSE_V1 } from './rules.ts'

export interface NaiveBaselineReplayEpisode {
  readonly episodeId: string
  readonly baseline: BaselineKind
  readonly symbol: string
  readonly openedSessionDate: string
  readonly closedSessionDate?: string
  readonly snapshotHash: string
  readonly outcomes: readonly TrendForwardOutcome[]
}

export interface NaiveBaselineReplayResult {
  readonly from: string
  readonly to: string
  readonly completeSpySessions: number
  readonly episodes: readonly NaiveBaselineReplayEpisode[]
}

export interface ReplayNaiveBaselineHistoryInput {
  readonly bars: BarsBySymbol
  readonly from: string
  readonly to: string
}

const INACTIVE: BaselineStateSnapshot = Object.freeze({
  CLOSE_ABOVE_SMA20: false,
  POSITIVE_RS20_VS_SPY: false,
})

/**
 * Replays the two frozen naive baselines in actual SPY-session order.
 * Historical sessions before `from` warm the state machine, but only episodes
 * whose false-to-true transition occurs inside the requested range are emitted.
 */
export function replayNaiveBaselineHistory(
  input: ReplayNaiveBaselineHistoryInput,
): NaiveBaselineReplayResult {
  validateRange(input.from, input.to)
  const spySessions = completedSpySessions(input.bars.SPY ?? Object.freeze([]), input.to)
  let states = new Map<string, BaselineStateSnapshot>()
  let activeEpisodeIds = new Map<string, string>()
  let episodesById = new Map<string, NaiveBaselineReplayEpisode>()
  let episodeOrder: readonly string[] = Object.freeze([])

  for (const sessionDate of spySessions) {
    for (const symbol of TREND_UNIVERSE_V1.candidates) {
      const previous = states.get(symbol) ?? INACTIVE
      const evaluation = evaluateNaiveBaselines({
        symbol,
        candidate: input.bars[symbol] ?? Object.freeze([]),
        spy: input.bars.SPY ?? Object.freeze([]),
        evaluatedThrough: sessionDate,
        previous,
      })
      if (evaluation.eligibility.status !== 'ELIGIBLE') continue

      const nextState = Object.freeze(Object.fromEntries(
        evaluation.signals.map((signal) => [signal.kind, signal.active]),
      )) as BaselineStateSnapshot
      states = new Map(states).set(symbol, nextState)

      for (const signal of evaluation.signals) {
        const stateKey = `${symbol}:${signal.kind}`
        if (signal.transition === 'OPEN') {
          const episodeId = baselineEpisodeId(symbol, signal.kind, sessionDate)
          activeEpisodeIds = new Map(activeEpisodeIds).set(stateKey, episodeId)
          if (sessionDate < input.from || sessionDate > input.to) continue
          const episode = createEpisode({
            episodeId,
            baseline: signal.kind,
            symbol,
            openedSessionDate: sessionDate,
            snapshotHash: evaluation.snapshotHash,
            stockBars: input.bars[symbol] ?? Object.freeze([]),
            spyBars: input.bars.SPY ?? Object.freeze([]),
            asOfDate: input.to,
          })
          episodesById = new Map(episodesById).set(episodeId, episode)
          episodeOrder = Object.freeze([...episodeOrder, episodeId])
          continue
        }
        if (signal.transition !== 'CLOSE') continue
        const episodeId = activeEpisodeIds.get(stateKey)
        activeEpisodeIds = withoutKey(activeEpisodeIds, stateKey)
        if (!episodeId) continue
        const episode = episodesById.get(episodeId)
        if (!episode) continue
        episodesById = new Map(episodesById).set(episodeId, deepFreeze({
          ...episode,
          closedSessionDate: sessionDate,
        }))
      }
    }
  }

  const episodes = Object.freeze(episodeOrder.map((episodeId) => episodesById.get(episodeId)!))
  return deepFreeze({
    from: input.from,
    to: input.to,
    completeSpySessions: spySessions.filter((date) => date >= input.from).length,
    episodes,
  })
}

function createEpisode(input: Readonly<{
  episodeId: string
  baseline: BaselineKind
  symbol: string
  openedSessionDate: string
  snapshotHash: string
  stockBars: readonly MarketBar[]
  spyBars: readonly MarketBar[]
  asOfDate: string
}>): NaiveBaselineReplayEpisode {
  return deepFreeze({
    episodeId: input.episodeId,
    baseline: input.baseline,
    symbol: input.symbol,
    openedSessionDate: input.openedSessionDate,
    snapshotHash: input.snapshotHash,
    outcomes: resolveTrendOutcomes({
      openedSessionDate: input.openedSessionDate,
      stockBars: input.stockBars,
      spyBars: input.spyBars,
      asOfDate: input.asOfDate,
    }),
  })
}

function baselineEpisodeId(symbol: string, baseline: BaselineKind, openedSessionDate: string): string {
  return stableHash({
    ruleVersion: BASELINE_RULE_VERSION,
    symbol,
    baseline,
    openedSessionDate,
  })
}

function completedSpySessions(bars: readonly MarketBar[], cutoff: string): readonly string[] {
  return Object.freeze([...new Set(bars
    .filter((bar) => validBar(bar) && bar.timestamp.slice(0, 10) <= cutoff
      && isObservedTradingSession(bar.timestamp.slice(0, 10)))
    .map((bar) => bar.timestamp.slice(0, 10)))].sort())
}

function validBar(bar: MarketBar): boolean {
  return /^\d{4}-\d{2}-\d{2}T/.test(bar.timestamp)
    && [bar.open, bar.high, bar.low, bar.close, bar.volume]
      .every((value) => Number.isFinite(value) && value > 0)
}

function isObservedTradingSession(date: string): boolean {
  const calendar = getNyseTradingDay(date)
  if (calendar.status !== 'UNKNOWN') return calendar.status === 'OPEN'
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay()
  return weekday !== 0 && weekday !== 6
}

function withoutKey<K, V>(source: ReadonlyMap<K, V>, key: K): Map<K, V> {
  return new Map([...source].filter(([candidate]) => candidate !== key))
}

function validateRange(from: string, to: string): void {
  validateDate(from, 'from')
  validateDate(to, 'to')
  if (from > to) throw new Error('replay range must be ascending')
}

function validateDate(value: string, field: string): void {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)
    || !Number.isFinite(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${field} must be YYYY-MM-DD`)
  }
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}
