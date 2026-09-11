import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import type { RuleConfig } from '../config/rules.ts'
import { CORE_ASSET_IDS, type CoreAssetId } from '../../src/types.ts'
import { deriveSignal } from '../../src/lib/signal.ts'
import { buildVotes, calculateSharedMetrics, type AssetMetrics } from './dashboard-service.ts'
import { calculateRsi, drawdown, percentReturn, realizedVolatilityPercent, round } from './metrics.ts'

/**
 * Replays the vote mapping across history so a rule change can be judged now rather
 * than after years of forward samples.
 *
 * Deliberately daily-only. `calculateAssetMetrics` needs five-minute bars for VWAP,
 * which is impractical across years and unnecessary here: VWAP gates the Setup ->
 * Confirmed transition, never the direction of a vote, and direction is what v0.4
 * changed. The replay therefore measures the mapping, not the full state machine.
 *
 * **This is not out-of-sample evidence.** The v0.4 thresholds were chosen while looking
 * at this same history, so a favourable result confirms only that the intended change
 * took effect — it cannot establish that the rules generalise. Treat a bad result as
 * informative and a good one as merely not-disqualifying.
 */

export const REPLAY_METHOD_VERSION = 'daily-vote-replay-v1'
export const HORIZONS = [1, 5, 20] as const
export type ReplayHorizon = (typeof HORIZONS)[number]

export interface ReplayEpisode {
  readonly sessionDate: string
  readonly asset: CoreAssetId
  readonly direction: string
  readonly stage: string
  readonly buyEvidence: number
  readonly sellEvidence: number
  readonly returns: Readonly<Partial<Record<ReplayHorizon, number>>>
  readonly spyReturns: Readonly<Partial<Record<ReplayHorizon, number>>>
  readonly excess: Readonly<Partial<Record<ReplayHorizon, number>>>
}

export interface ReplaySummaryRow {
  readonly direction: string
  readonly horizon: ReplayHorizon
  readonly samples: number
  readonly avgReturnPct: number
  /** Same asset held unconditionally over the replay window — the timing baseline. */
  readonly avgBuyHoldPct: number
  /** Signal minus unconditional hold. This is the only number that measures timing. */
  readonly timingEdgePct: number
  readonly avgSpyReturnPct: number
  readonly avgExcessVsSpyPct: number
  readonly positiveTimingEdge: number
}

/** Mean forward return of each asset across every replayed session, per horizon. */
export type BuyHoldBaseline = Readonly<Record<string, Readonly<Partial<Record<ReplayHorizon, number>>>>>

export interface ReplayResult {
  readonly ruleVersion: string
  readonly sessions: number
  readonly episodes: readonly ReplayEpisode[]
  readonly baseline: BuyHoldBaseline
  readonly summary: readonly ReplaySummaryRow[]
}

const MIN_HISTORY_SESSIONS = 260

/** Daily-only metrics: everything `buildVotes` reads except the intraday VWAP. */
function dailyMetrics(symbol: CoreAssetId, bars: readonly MarketBar[]): AssetMetrics | undefined {
  const latest = bars.at(-1)
  if (!latest) return undefined
  const closes = bars.map((bar) => bar.close)
  return {
    symbol,
    price: latest.close,
    timestamp: latest.timestamp,
    rsi6: calculateRsi(closes, 6),
    return5: percentReturn(closes, 5),
    drawdown25: drawdown(closes, 25),
    drawdown252: drawdown(closes, 252),
    realizedVolatility: realizedVolatilityPercent(closes),
  }
}

function sessionDates(bars: BarsBySymbol): readonly string[] {
  return [...new Set((bars.SPY ?? []).map((bar) => bar.timestamp.slice(0, 10)))].sort()
}

/** Bars strictly at or before `date`, so a session can never read its own future. */
function upTo(bars: readonly MarketBar[] | undefined, date: string): readonly MarketBar[] {
  return (bars ?? []).filter((bar) => bar.timestamp.slice(0, 10) <= date)
}

function sliceAll(bars: BarsBySymbol, date: string): BarsBySymbol {
  return Object.fromEntries(Object.entries(bars).map(([symbol, series]) => [symbol, upTo(series, date)]))
}

/**
 * Forward return using the same convention as live outcomes: enter at the next
 * session's open, exit at the horizon close. Entering at the signal's own close would
 * assume a fill at a price only known after the decision existed.
 */
function forwardReturn(bars: readonly MarketBar[], index: number, horizon: number): number | undefined {
  const entry = bars[index + 1]
  const exit = bars[index + horizon]
  if (!entry || !exit || !(entry.open > 0)) return undefined
  return round(((exit.close / entry.open) - 1) * 100)
}

export function replayVotes(bars: BarsBySymbol, rules: RuleConfig): ReplayResult {
  const dates = sessionDates(bars)
  const spy = bars.SPY ?? []
  const spyIndexByDate = new Map(spy.map((bar, index) => [bar.timestamp.slice(0, 10), index]))
  const episodes: ReplayEpisode[] = []
  let sessions = 0

  for (const date of dates.slice(MIN_HISTORY_SESSIONS)) {
    const sliced = sliceAll(bars, date)
    const now = new Date(`${date}T21:00:00.000Z`)
    const shared = calculateSharedMetrics(sliced, now)
    sessions += 1

    for (const asset of CORE_ASSET_IDS) {
      const assetBars = sliced[asset] ?? []
      const metric = dailyMetrics(asset, assetBars)
      if (!metric || assetBars.length < MIN_HISTORY_SESSIONS) continue

      const votes = buildVotes(metric, {}, shared, rules, now)
      const evidence = deriveSignal(votes, rules.stage)
      if (evidence.direction === 'NEUTRAL' && evidence.stage === 'NORMAL') continue

      const assetIndex = assetBars.length - 1
      const spyIndex = spyIndexByDate.get(date)
      const returns: Partial<Record<ReplayHorizon, number>> = {}
      const spyReturns: Partial<Record<ReplayHorizon, number>> = {}
      const excess: Partial<Record<ReplayHorizon, number>> = {}
      for (const horizon of HORIZONS) {
        const assetReturn = forwardReturn(bars[asset] ?? [], assetIndex, horizon)
        const spyReturn = spyIndex === undefined ? undefined : forwardReturn(spy, spyIndex, horizon)
        if (assetReturn === undefined || spyReturn === undefined) continue
        returns[horizon] = assetReturn
        spyReturns[horizon] = spyReturn
        excess[horizon] = round(assetReturn - spyReturn)
      }

      episodes.push(Object.freeze({
        sessionDate: date, asset,
        direction: evidence.direction, stage: evidence.stage,
        buyEvidence: evidence.buyEvidence, sellEvidence: evidence.sellEvidence,
        returns: Object.freeze(returns), spyReturns: Object.freeze(spyReturns), excess: Object.freeze(excess),
      }))
    }
  }

  const baseline = buildBuyHoldBaseline(bars, dates.slice(MIN_HISTORY_SESSIONS))
  return Object.freeze({
    ruleVersion: rules.ruleVersion, sessions,
    episodes: Object.freeze(episodes), baseline,
    summary: summarize(episodes, baseline),
  })
}

/**
 * What each asset returned on an average session of the replay window, regardless of
 * any signal.
 *
 * Without it, "excess vs SPY" on a high-beta asset measures beta, not skill: SMH beat
 * SPY by roughly 3% per 20 sessions across this window whether or not anything fired.
 * A signal is only worth having if it beats simply holding the same asset.
 */
export function buildBuyHoldBaseline(bars: BarsBySymbol, dates: readonly string[]): BuyHoldBaseline {
  const replayed = new Set(dates)
  const baseline: Record<string, Partial<Record<ReplayHorizon, number>>> = {}
  for (const asset of CORE_ASSET_IDS) {
    const series = bars[asset] ?? []
    const perHorizon: Partial<Record<ReplayHorizon, number>> = {}
    for (const horizon of HORIZONS) {
      const values: number[] = []
      series.forEach((bar, index) => {
        if (!replayed.has(bar.timestamp.slice(0, 10))) return
        const value = forwardReturn(series, index, horizon)
        if (value !== undefined) values.push(value)
      })
      if (values.length > 0) {
        perHorizon[horizon] = round(values.reduce((total, value) => total + value, 0) / values.length)
      }
    }
    baseline[asset] = Object.freeze(perHorizon)
  }
  return Object.freeze(baseline)
}

export function summarize(
  episodes: readonly ReplayEpisode[],
  baseline: BuyHoldBaseline,
): readonly ReplaySummaryRow[] {
  const rows: ReplaySummaryRow[] = []
  for (const direction of ['BUY', 'SELL', 'CONFLICT', 'NEUTRAL']) {
    for (const horizon of HORIZONS) {
      const matching = episodes.filter((episode) =>
        episode.direction === direction && episode.excess[horizon] !== undefined)
      if (matching.length === 0) continue
      const mean = (pick: (episode: ReplayEpisode) => number) =>
        matching.reduce((total, episode) => total + pick(episode), 0) / matching.length
      // Each episode is compared with its own asset's baseline, so a mix of assets
      // cannot let one high-beta name carry the average.
      const holdFor = (episode: ReplayEpisode) => baseline[episode.asset]?.[horizon] ?? 0
      const edgeFor = (episode: ReplayEpisode) => (episode.returns[horizon] as number) - holdFor(episode)
      rows.push(Object.freeze({
        direction, horizon, samples: matching.length,
        avgReturnPct: round(mean((episode) => episode.returns[horizon] as number)),
        avgBuyHoldPct: round(mean(holdFor)),
        timingEdgePct: round(mean(edgeFor)),
        avgSpyReturnPct: round(mean((episode) => episode.spyReturns[horizon] as number)),
        avgExcessVsSpyPct: round(mean((episode) => episode.excess[horizon] as number)),
        positiveTimingEdge: matching.filter((episode) => edgeFor(episode) > 0).length,
      }))
    }
  }
  return Object.freeze(rows)
}
