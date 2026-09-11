import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { getNyseTradingDay } from '../market/nyse-calendar.ts'
import { expectedLatestNyseDailyDate } from '../single-stock/analysis.ts'
import type { TrendEvaluation, TrendPhase } from './domain.ts'
import { evaluateTrendSession } from './evaluator.ts'
import { TREND_RULE_VERSION, TREND_UNIVERSE_V1 } from './rules.ts'

const HISTORY_DAYS = 430
const DAY_MILLISECONDS = 86_400_000
const DELAYED_SIP_MARGIN_MILLISECONDS = (15 * 60 * 1_000) + 1_000

export type TrendRunClaim = Readonly<
  | { readonly state: 'CLAIMED'; readonly runId: string }
  | { readonly state: 'COMPLETED' }
  | { readonly state: 'IN_PROGRESS' }
>

export type TrendRunErrorCode = 'PROVIDER_UNAVAILABLE' | 'PUBLISH_FAILED'

export interface TrendPreviousState {
  readonly previousPhase?: TrendPhase
  readonly qualifyingStreak: number
}

export interface TrendRunStore {
  readonly claimRun: (input: Readonly<{
    runDate: string
    startedAt: string
    ruleVersion: string
    universeVersion: string
  }>) => TrendRunClaim
  readonly previousState: (symbol: string) => TrendPreviousState
  readonly publish: (input: Readonly<{
    runId: string
    runDate: string
    collectedAt: string
    providerWatermark: string | null
    bars: BarsBySymbol
    evaluations: readonly TrendEvaluation[]
  }>) => Readonly<{ observations: number; episodesChanged: number }>
  readonly resolveOutcomes: (input: Readonly<{
    bars: BarsBySymbol
    asOfDate: string
    resolvedAt: string
  }>) => number
  readonly completeRun: (input: Readonly<{
    runId: string
    completedAt: string
    observations: number
    episodesChanged: number
  }>) => void
  readonly failRun: (input: Readonly<{
    runId: string
    failedAt: string
    errorCode: TrendRunErrorCode
  }>) => void
}

export type TrendRunResult = Readonly<
  | { status: 'COMPLETED'; runDate: string; degradedSymbols: readonly string[] }
  | { status: 'ALREADY_COMPLETED' | 'IN_PROGRESS'; runDate: string }
  | { status: 'FAILED'; runDate: string; errorCode: TrendRunErrorCode }
>

interface TrendRunnerDependencies {
  readonly store: TrendRunStore
  readonly getBars: (
    symbols: readonly string[],
    timeframe: '1Day',
    start: Date,
    end: Date,
  ) => Promise<ProviderResult<BarsBySymbol>>
  readonly now?: () => Date
}

export interface TrendRunner {
  readonly run: (runDate: string) => Promise<TrendRunResult>
}

export function createTrendRunner(dependencies: TrendRunnerDependencies): TrendRunner {
  const now = dependencies.now ?? (() => new Date())
  return Object.freeze({
    run: async (runDate: string): Promise<TrendRunResult> => {
      assertOpenNyseDate(runDate)
      const started = now()
      const claim = dependencies.store.claimRun({
        runDate,
        startedAt: started.toISOString(),
        ruleVersion: TREND_RULE_VERSION,
        universeVersion: TREND_UNIVERSE_V1.version,
      })
      if (claim.state === 'COMPLETED') return Object.freeze({ status: 'ALREADY_COMPLETED', runDate })
      if (claim.state === 'IN_PROGRESS') return Object.freeze({ status: 'IN_PROGRESS', runDate })

      const symbols = Object.freeze([...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks])
      const end = new Date(started.getTime() - DELAYED_SIP_MARGIN_MILLISECONDS)
      const start = new Date(end.getTime() - (HISTORY_DAYS * DAY_MILLISECONDS))
      let provider: ProviderResult<BarsBySymbol>
      try {
        provider = await dependencies.getBars(symbols, '1Day', start, end)
      } catch {
        return failRun(dependencies.store, claim.runId, runDate, now(), 'PROVIDER_UNAVAILABLE')
      }
      if (!provider.status.ok || !provider.data) {
        return failRun(dependencies.store, claim.runId, runDate, now(), 'PROVIDER_UNAVAILABLE')
      }

      try {
        const peers = Object.freeze(Object.fromEntries(
          TREND_UNIVERSE_V1.candidates.map((symbol) => [symbol, provider.data?.[symbol] ?? Object.freeze([])]),
        ))
        const evaluations = Object.freeze(TREND_UNIVERSE_V1.candidates.map((symbol) => {
          const previous = dependencies.store.previousState(symbol)
          return evaluateTrendSession({
            symbol,
            candidate: provider.data?.[symbol] ?? Object.freeze([]),
            spy: provider.data?.SPY ?? Object.freeze([]),
            smh: provider.data?.SMH ?? Object.freeze([]),
            peers,
            evaluatedThrough: runDate,
            previousPhase: previous.previousPhase ?? 'FORMING',
            qualifyingStreak: previous.qualifyingStreak,
          })
        }))
        const counts = dependencies.store.publish({
          runId: claim.runId,
          runDate,
          collectedAt: started.toISOString(),
          providerWatermark: provider.status.updatedAt ?? null,
          bars: provider.data,
          evaluations,
        })
        dependencies.store.resolveOutcomes({
          bars: provider.data,
          asOfDate: runDate,
          resolvedAt: now().toISOString(),
        })
        dependencies.store.completeRun({ runId: claim.runId, completedAt: now().toISOString(), ...counts })
        return Object.freeze({
          status: 'COMPLETED',
          runDate,
          degradedSymbols: Object.freeze(evaluations
            .filter((evaluation) => evaluation.eligibility.status === 'INELIGIBLE')
            .map((evaluation) => evaluation.symbol)),
        })
      } catch {
        return failRun(dependencies.store, claim.runId, runDate, now(), 'PUBLISH_FAILED')
      }
    },
  })
}

export async function runTrendCli(input: Readonly<{
  args: readonly string[]
  runner: TrendRunner
  enabled: boolean
  now?: () => Date
  write: (message: string) => void
}>): Promise<number> {
  if (!input.enabled) {
    input.write(`[opportunity-trend] FEATURE_DISABLED rule=${TREND_RULE_VERSION}`)
    return 0
  }
  let runDate: string
  try {
    runDate = parseTrendRunDate(input.args, (input.now ?? (() => new Date()))())
  } catch {
    input.write('[opportunity-trend] INVALID_DATE：请使用 --date=YYYY-MM-DD（NYSE 开市日）')
    return 2
  }
  const result = await input.runner.run(runDate)
  if (result.status === 'FAILED') {
    input.write(`[opportunity-trend] FAILED date=${runDate} code=${result.errorCode}`)
    return 1
  }
  const degraded = result.status === 'COMPLETED' ? result.degradedSymbols.join(',') || 'NONE' : 'NONE'
  input.write(`[opportunity-trend] ${result.status} date=${runDate} degraded=${degraded}`)
  return 0
}

export function parseTrendRunDate(args: readonly string[], now: Date): string {
  if (args.length > 1 || args.some((argument) => !argument.startsWith('--date='))) throw new Error('invalid arguments')
  const explicit = args[0]?.slice('--date='.length)
  if (args.length === 1 && !explicit) throw new Error('invalid date')
  const runDate = explicit ?? expectedLatestNyseDailyDate(now)
  assertOpenNyseDate(runDate)
  return runDate
}

function assertOpenNyseDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || getNyseTradingDay(value).status !== 'OPEN') {
    throw new Error('run date must be an open NYSE date')
  }
}

function failRun(
  store: TrendRunStore,
  runId: string,
  runDate: string,
  failedAt: Date,
  errorCode: TrendRunErrorCode,
): TrendRunResult {
  try { store.failRun({ runId, failedAt: failedAt.toISOString(), errorCode }) } catch { /* preserve the safe primary result */ }
  return Object.freeze({ status: 'FAILED', runDate, errorCode })
}
