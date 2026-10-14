import type { RadarRankingRunInput } from '../db/radar-ranking-repository.ts'
import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { MOVE_RULES_HASH, MOVE_RULE_VERSION, rankMoveCandidates, type MoveRankingResult } from './move-ranker.ts'
import { RANK_RULE_VERSION, RANK_RULES, RANK_RULES_HASH, rankCandidates } from './ranker.ts'

/**
 * Builds one session's candidate list from a mechanically generated universe.
 *
 * The universe is derived every run rather than stored. A fixed list is why the previous
 * trend engine could never have surfaced SNDK: it was spun out of WDC after the list was
 * written, and "the next one" is by definition not on a list written before it existed.
 *
 * Liquidity is screened first on a short window, and only the survivors are asked for the
 * full year of history — the difference is roughly 5,000 symbols against 1,300.
 */
const DAY_MILLISECONDS = 86_400_000
const LIQUIDITY_WINDOW_DAYS = 45
const HISTORY_WINDOW_DAYS = 400
/** The free SIP tier refuses the most recent 15 minutes. */
const DELAYED_SIP_MARGIN_MILLISECONDS = (15 * 60 * 1_000) + 60_000

export interface RankingUniverseAsset {
  readonly symbol: string
  readonly name: string
  readonly exchange: string
  readonly tradable: boolean
}

export type GetBars = (
  symbols: readonly string[],
  timeframe: '1Day',
  start: Date,
  end: Date,
) => Promise<ProviderResult<BarsBySymbol>>

export interface RankingRunResult extends Omit<RadarRankingRunInput, 'completedAt'> {
  /**
   * Every eligible symbol's name, not only the scored survivors.
   *
   * A name belongs to the symbol regardless of whether it passed today's gates. Keying
   * the refresh to survivors left MU nameless: it was recorded at rank 3 in the morning
   * and had slipped below the 50-day average by the next run, so the later pass never
   * saw it — while the recorded list still displayed it.
   */
  readonly companyNames: readonly (readonly [string, string])[]
  /**
   * `move-v1` scored on the same pull.
   *
   * Two detectors on one provider pass rather than two: the liquidity screen fetches
   * 5,370 symbols and the history pull another 1,266, and running them twice would
   * double that for no gain — both rulesets want the same bars.
   */
  readonly move: Readonly<{
    ruleVersion: typeof MOVE_RULE_VERSION
    rulesHash: string
    sessionDate: string
    marketDataAt: string
    universeSize: number
    liquidSize: number
    exclusionCounts: MoveRankingResult['exclusionCounts']
    candidates: readonly {
      symbol: string
      score: number
      closePrice: number
      companyName: string | null
      readings: Readonly<Record<string, number>>
    }[]
  }>
}

export interface RankingRunnerOptions {
  readonly listAssets: () => Promise<readonly RankingUniverseAsset[]>
  readonly getBars: GetBars
  readonly now?: () => Date
}

export class RankingRunError extends Error {
  constructor(readonly code: 'UNIVERSE_UNAVAILABLE' | 'BARS_UNAVAILABLE', message: string) {
    super(message)
    this.name = 'RankingRunError'
  }
}

const LISTED_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX'])
// ponytail: Alpaca's asset list carries no stock/ETF flag, so funds are excluded by name.
// Both false positives and false negatives are possible; replace when a security-type
// source is available.
const FUND_NAME = /\b(ETF|ETN|Fund|Trust|Index|Shares|Portfolio|ProShares|iShares|SPDR|Direxion|Invesco|Vanguard|Bitcoin|Ethereum)\b/i

export function createRankingRunner(options: RankingRunnerOptions) {
  const now = options.now ?? (() => new Date())

  return {
    async run(): Promise<RankingRunResult> {
      const instant = now()
      const end = new Date(instant.getTime() - DELAYED_SIP_MARGIN_MILLISECONDS)

      const assets = await options.listAssets()
      const eligible = assets
        .filter((asset) => asset.tradable && LISTED_EXCHANGES.has(asset.exchange)
          && !FUND_NAME.test(asset.name) && /^[A-Z]{1,5}$/.test(asset.symbol))
      const universe = eligible.map((asset) => asset.symbol)
      const names = new Map(eligible.map((asset) => [asset.symbol, asset.name]))
      if (universe.length === 0) {
        throw new RankingRunError('UNIVERSE_UNAVAILABLE', '资产名单为空，无法机械生成候选池')
      }

      const recent = await fetchBars(options.getBars, universe,
        new Date(end.getTime() - LIQUIDITY_WINDOW_DAYS * DAY_MILLISECONDS), end)
      const liquid = Object.entries(recent)
        .filter(([, rows]) => rows.length >= RANK_RULES.advSessions
          && rows.slice(-RANK_RULES.advSessions)
            .reduce((sum, bar) => sum + bar.close * bar.volume, 0) / RANK_RULES.advSessions
            >= RANK_RULES.minAdvUsd)
        .map(([symbol]) => symbol)
        .sort()

      const history = liquid.length === 0 ? {} : await fetchBars(options.getBars, liquid,
        new Date(end.getTime() - HISTORY_WINDOW_DAYS * DAY_MILLISECONDS), end)

      const result = rankCandidates(liquid.map((symbol) => ({
        symbol,
        closes: (history[symbol] ?? []).map((bar) => bar.close),
        volumes: (history[symbol] ?? []).map((bar) => bar.volume),
      })))

      const moveResult = rankMoveCandidates(liquid.map((symbol) => ({
        symbol,
        closes: (history[symbol] ?? []).map((bar) => bar.close),
        volumes: (history[symbol] ?? []).map((bar) => bar.volume),
      })))

      const latestBar = Object.values(history).flat()
        .reduce<string | undefined>((latest, bar) =>
          !latest || bar.timestamp > latest ? bar.timestamp : latest, undefined)
      if (!latestBar) throw new RankingRunError('BARS_UNAVAILABLE', '没有取到任何日线，无法记录名单')

      return {
        sessionDate: easternDate(new Date(latestBar)),
        ruleVersion: RANK_RULE_VERSION,
        rulesHash: RANK_RULES_HASH,
        universeSize: universe.length,
        liquidSize: liquid.length,
        exclusionCounts: result.exclusionCounts,
        marketDataAt: latestBar,
        candidates: result.scored.map((candidate) => ({
          ...candidate,
          closePrice: (history[candidate.symbol] ?? []).at(-1)?.close ?? 0,
          companyName: names.get(candidate.symbol) ?? null,
        })).filter((candidate) => candidate.closePrice > 0),
        companyNames: eligible
          .filter((asset) => asset.name.trim().length > 0)
          .map((asset) => [asset.symbol, asset.name] as const),
        move: Object.freeze({
          ruleVersion: MOVE_RULE_VERSION,
          rulesHash: MOVE_RULES_HASH,
          sessionDate: easternDate(new Date(latestBar)),
          marketDataAt: latestBar,
          universeSize: universe.length,
          liquidSize: liquid.length,
          exclusionCounts: moveResult.exclusionCounts,
          candidates: moveResult.scored.map((candidate) => ({
            symbol: candidate.symbol,
            score: candidate.score,
            closePrice: candidate.closePrice,
            companyName: names.get(candidate.symbol) ?? null,
            readings: { ...candidate.readings },
          })),
        }),
      }
    },
  }
}

async function fetchBars(
  getBars: GetBars,
  symbols: readonly string[],
  start: Date,
  end: Date,
): Promise<BarsBySymbol> {
  const merged: BarsBySymbol = {}
  for (let index = 0; index < symbols.length; index += 200) {
    const result = await getBars(symbols.slice(index, index + 200), '1Day', start, end)
    if (!result.data) {
      throw new RankingRunError('BARS_UNAVAILABLE',
        `行情不可用：${result.status.message ?? result.status.id}`)
    }
    for (const [symbol, rows] of Object.entries(result.data)) merged[symbol] = rows
  }
  return merged
}

function easternDate(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(instant)
}
