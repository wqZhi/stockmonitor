import { randomUUID } from 'node:crypto'

import type { SqliteSingleStockResearchRepository } from '../db/single-stock-research-repository.ts'
import type { SqliteWatchlistRepository } from '../db/watchlist-repository.ts'
import { getNyseTradingDay } from '../market/nyse-calendar.ts'
import { classifyRegime } from '../market/regime.ts'
import type { BarsBySymbol, MarketBar, ProviderResult } from '../providers/types.ts'
import { buildSingleStockAnalysis } from './analysis.ts'
import { resolveForwardOutcomes } from './research-outcomes.ts'
import {
  buildResearchRuleSnapshot,
  hashResearchSnapshot,
  OUTCOME_METHOD_VERSION,
  RESEARCH_RULE_VERSION,
  stableStringify,
} from './research-rules.ts'

const HISTORY_DAYS = 430
const DAY_MILLISECONDS = 86_400_000

export type ResearchRunClaim = Readonly<
  | { readonly state: 'CLAIMED'; readonly runId: string }
  | { readonly state: 'COMPLETED' }
  | { readonly state: 'IN_PROGRESS' }
>
export type ResearchRunErrorCode = 'PROVIDER_UNAVAILABLE' | 'PUBLISH_FAILED'

export interface SingleStockResearchPublishInput {
  readonly runDate: string
  readonly runId: string
  readonly collectedAt: string
  readonly symbols: readonly string[]
  readonly observationSymbols: readonly string[]
  readonly bars: BarsBySymbol
}

export interface SingleStockResearchRunStore {
  readonly listWatchlistedSingleStocks: () => readonly string[]
  readonly listPendingResearchSymbols: () => readonly string[]
  readonly claimRun: (input: { readonly runDate: string; readonly startedAt: string }) => ResearchRunClaim
  readonly publish: (input: SingleStockResearchPublishInput) => {
    readonly observations: number
    readonly matured5d: number
    readonly matured20d: number
    readonly degradedSymbols: readonly string[]
  }
  readonly completeRun: (input: {
    readonly runDate: string
    readonly runId: string
    readonly completedAt: string
    readonly status: 'COMPLETED' | 'SKIPPED'
    readonly observations: number
    readonly matured5d: number
    readonly matured20d: number
    readonly degradedSymbols: readonly string[]
  }) => void
  readonly failRun: (input: {
    readonly runDate: string
    readonly runId: string
    readonly failedAt: string
    readonly errorCode: ResearchRunErrorCode
  }) => void
}

export type SingleStockResearchRunResult = Readonly<
  | { status: 'COMPLETED'; runDate: string; degradedSymbols: readonly string[] }
  | { status: 'SKIPPED' | 'ALREADY_COMPLETED' | 'IN_PROGRESS'; runDate: string }
  | { status: 'FAILED'; runDate: string; errorCode: ResearchRunErrorCode }
>

interface SingleStockResearchRunnerDependencies {
  readonly store: SingleStockResearchRunStore
  readonly getBars: (
    symbols: readonly string[],
    timeframe: '1Day',
    start: Date,
    end: Date,
  ) => Promise<ProviderResult<BarsBySymbol>>
  readonly now?: () => Date
}

export interface SingleStockResearchRunner {
  readonly run: (runDate: string) => Promise<SingleStockResearchRunResult>
}

export async function runSingleStockResearchCli(input: Readonly<{
  args: readonly string[]
  runner: SingleStockResearchRunner
  enabled: boolean
  now?: () => Date
  write: (message: string) => void
}>): Promise<number> {
  if (!input.enabled) {
    input.write('[single-stock-research] FEATURE_DISABLED')
    return 0
  }
  let runDate: string
  try {
    runDate = parseResearchRunDate(input.args, (input.now ?? (() => new Date()))())
  } catch {
    input.write('[single-stock-research] INVALID_DATE：请使用 --date=YYYY-MM-DD（NYSE 开市日）')
    return 2
  }
  const result = await input.runner.run(runDate)
  if (result.status === 'FAILED') {
    input.write(`[single-stock-research] FAILED date=${runDate} code=${result.errorCode}`)
    return 1
  }
  const degraded = result.status === 'COMPLETED' ? result.degradedSymbols.join(',') || 'NONE' : 'NONE'
  input.write(`[single-stock-research] ${result.status} date=${runDate} degraded=${degraded}`)
  return 0
}

export function parseResearchRunDate(args: readonly string[], now: Date): string {
  if (args.some((argument) => !argument.startsWith('--date=')) || args.filter((argument) => argument.startsWith('--date=')).length > 1) {
    throw new Error('invalid arguments')
  }
  const explicit = args[0]?.slice('--date='.length)
  if (args.length === 1 && !explicit) throw new Error('invalid date')
  const runDate = explicit ?? NEW_YORK_DATE.format(now)
  assertOpenNyseDate(runDate)
  return runDate
}

export function createSingleStockResearchRunner(
  dependencies: SingleStockResearchRunnerDependencies,
): SingleStockResearchRunner {
  const now = dependencies.now ?? (() => new Date())

  return Object.freeze({
    run: async (runDate: string) => {
      assertOpenNyseDate(runDate)
      const startedAt = now().toISOString()
      const claim = dependencies.store.claimRun({ runDate, startedAt })
      if (claim.state === 'COMPLETED') return Object.freeze({ status: 'ALREADY_COMPLETED', runDate })
      if (claim.state === 'IN_PROGRESS') return Object.freeze({ status: 'IN_PROGRESS', runDate })

      let observationSymbols: readonly string[]
      let symbols: readonly string[]
      try {
        observationSymbols = uniqueSymbols(dependencies.store.listWatchlistedSingleStocks())
        symbols = uniqueSymbols([...observationSymbols, ...dependencies.store.listPendingResearchSymbols()])
      } catch {
        return fail(dependencies.store, runDate, claim.runId, now(), 'PUBLISH_FAILED')
      }
      if (symbols.length === 0) {
        try {
          dependencies.store.completeRun({
            runDate, runId: claim.runId, completedAt: now().toISOString(), status: 'SKIPPED', observations: 0, matured5d: 0, matured20d: 0,
            degradedSymbols: Object.freeze([]),
          })
          return Object.freeze({ status: 'SKIPPED', runDate })
        } catch {
          return fail(dependencies.store, runDate, claim.runId, now(), 'PUBLISH_FAILED')
        }
      }

      const end = now()
      const start = new Date(end.getTime() - HISTORY_DAYS * DAY_MILLISECONDS)
      let provider: ProviderResult<BarsBySymbol>
      try {
        provider = await dependencies.getBars(Object.freeze([...symbols, 'SPY']), '1Day', start, end)
      } catch {
        return fail(dependencies.store, runDate, claim.runId, now(), 'PROVIDER_UNAVAILABLE')
      }
      if (!provider.status.ok || !provider.data) {
        return fail(dependencies.store, runDate, claim.runId, now(), 'PROVIDER_UNAVAILABLE')
      }

      try {
        const counts = dependencies.store.publish(Object.freeze({
          runDate,
          runId: claim.runId,
          collectedAt: end.toISOString(),
          symbols,
          observationSymbols,
          bars: provider.data,
        }))
        dependencies.store.completeRun({
          runDate, runId: claim.runId, completedAt: now().toISOString(), status: 'COMPLETED', ...counts,
        })
        return Object.freeze({ status: 'COMPLETED', runDate, degradedSymbols: counts.degradedSymbols })
      } catch {
        return fail(dependencies.store, runDate, claim.runId, now(), 'PUBLISH_FAILED')
      }
    },
  })
}

export function createSqliteSingleStockResearchRunStore(dependencies: Readonly<{
  repository: Pick<SqliteSingleStockResearchRepository,
    'startRun' | 'completeRun' | 'failRun' | 'appendObservation' | 'resolveOutcome' | 'listObservations' | 'listPendingOutcomeSymbols'>
  watchlists: Pick<SqliteWatchlistRepository, 'listItems'>
}>): SingleStockResearchRunStore {
  const store: SingleStockResearchRunStore = {
    listWatchlistedSingleStocks: () => Object.freeze(dependencies.watchlists.listItems()
      .filter((item) => item.assetType === 'SINGLE_STOCK')
      .map((item) => item.symbol)),
    listPendingResearchSymbols: () => dependencies.repository.listPendingOutcomeSymbols(RESEARCH_RULE_VERSION),
    claimRun: ({ runDate, startedAt }) => {
      const result = dependencies.repository.startRun({
        id: randomUUID(), cycleKey: runDate, runDate, startedAt,
        ruleVersion: RESEARCH_RULE_VERSION, inputWatermark: runDate,
      })
      if (result.state === 'ALREADY_COMPLETED') return Object.freeze({ state: 'COMPLETED' as const })
      if (result.state === 'ALREADY_ACTIVE') return Object.freeze({ state: 'IN_PROGRESS' as const })
      return Object.freeze({ state: 'CLAIMED' as const, runId: result.run.id })
    },
    publish: (input) => publishResearchBatch(dependencies.repository, input),
    completeRun: (input) => dependencies.repository.completeRun(
      input.runId,
      input.completedAt,
      input.observations,
      input.matured5d + input.matured20d,
    ),
    failRun: (input) => dependencies.repository.failRun(input.runId, input.failedAt, input.errorCode),
  }
  return Object.freeze(store)
}

function uniqueSymbols(symbols: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(symbols.filter((symbol) => symbol !== 'SPY'))].sort())
}

function publishResearchBatch(
  repository: Pick<SqliteSingleStockResearchRepository,
    'appendObservation' | 'resolveOutcome' | 'listObservations'>,
  input: SingleStockResearchPublishInput,
): { observations: number; matured5d: number; matured20d: number; degradedSymbols: readonly string[] } {
  const spyBars = input.bars.SPY ?? []
  const ruleSnapshot = buildResearchRuleSnapshot()
  const ruleSnapshotJson = stableStringify(ruleSnapshot)
  const regime = classifyRegime({ basedOn: 'SPY', closes: completedCloses(spyBars, input.runDate) })
  let observations = 0
  let matured5d = 0
  let matured20d = 0
  const degradedSymbols: string[] = []
  const observationSymbols = new Set(input.observationSymbols)

  for (const symbol of input.symbols) {
    const stockBars = input.bars[symbol] ?? []
    if (observationSymbols.has(symbol)) {
      try {
        const computed = buildSingleStockAnalysis(stockBars, spyBars, new Date(input.collectedAt))
        if (computed.capabilityCoverage !== 'PARTIAL') {
          degradedSymbols.push(symbol)
        } else {
          const observedSessionDate = newYorkDate(computed.marketDataAt)
          const spyClose = closeForSession(spyBars, observedSessionDate)
          if (observedSessionDate !== input.runDate || spyClose === undefined) {
            degradedSymbols.push(symbol)
          } else {
            const snapshotInput = Object.freeze({
              symbol, observedSessionDate, marketDataAt: computed.marketDataAt,
              stockClose: computed.observation.latestClose, spyClose,
              metrics: computed.observation, regime: Object.freeze({ name: regime.regime, confidence: regime.confidence }),
              provider: 'alpaca', adjustment: 'all', feed: 'sip',
            })
            const appended = repository.appendObservation({
              runId: input.runId, symbol, observedSessionDate, observedAt: input.collectedAt,
              marketDataAt: computed.marketDataAt, stockClose: computed.observation.latestClose, spyClose,
              return20dPct: computed.observation.return20dPct,
              spyReturn20dPct: computed.observation.spyReturn20dPct,
              relativeStrength20dPct: computed.observation.relativeStrength20dPct,
              relativeVolume20d: computed.observation.relativeVolume20d,
              realizedVolatility20dPct: computed.observation.realizedVolatility20dPct,
              regimeName: regime.regime, regimeConfidence: regime.confidence,
              ruleVersion: RESEARCH_RULE_VERSION, outcomeMethodVersion: OUTCOME_METHOD_VERSION,
              ruleSnapshotJson, inputSnapshotJson: stableStringify(snapshotInput),
              snapshotSha256: hashResearchSnapshot({ rule: ruleSnapshot, input: snapshotInput }),
            })
            if (appended.inserted) observations += 1
          }
        }
      } catch {
        // Preserve partial-batch progress while surfacing the degraded symbols to the caller/CLI.
        degradedSymbols.push(symbol)
      }
    }

    const historical = repository.listObservations({ symbol, ruleVersion: RESEARCH_RULE_VERSION, limit: 1_000 })
    for (const observation of historical) {
      const outcomes = resolveForwardOutcomes({
        observedSessionDate: observation.observedSessionDate,
        observedStockClose: observation.stockClose,
        observedSpyClose: observation.spyClose,
        stockBars,
        spyBars,
        now: new Date(input.collectedAt),
      })
      for (const outcome of outcomes) {
        const resolved = repository.resolveOutcome({ observationId: observation.id, ...outcome })
        if (resolved && outcome.horizon === 5) matured5d += 1
        if (resolved && outcome.horizon === 20) matured20d += 1
      }
    }
  }
  return Object.freeze({ observations, matured5d, matured20d, degradedSymbols: Object.freeze([...new Set(degradedSymbols)].sort()) })
}

function completedCloses(bars: readonly MarketBar[], throughDate: string): readonly number[] {
  return Object.freeze(bars
    .filter((bar) => Number.isFinite(bar.close) && bar.close > 0 && newYorkDate(bar.timestamp) <= throughDate)
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
    .map((bar) => bar.close))
}

function closeForSession(bars: readonly MarketBar[], sessionDate: string): number | undefined {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]
    if (bar && newYorkDate(bar.timestamp) === sessionDate && Number.isFinite(bar.close) && bar.close > 0) return bar.close
  }
  return undefined
}

const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})

function newYorkDate(timestamp: string): string {
  return NEW_YORK_DATE.format(new Date(timestamp))
}

function assertOpenNyseDate(runDate: string): void {
  const day = getNyseTradingDay(runDate)
  if (day.status !== 'OPEN') throw new Error('runDate 必须是日历覆盖内的 NYSE 开市日')
}

function fail(
  store: SingleStockResearchRunStore,
  runDate: string,
  runId: string,
  now: Date,
  errorCode: ResearchRunErrorCode,
): SingleStockResearchRunResult {
  store.failRun({ runDate, runId, failedAt: now.toISOString(), errorCode })
  return Object.freeze({ status: 'FAILED', runDate, errorCode })
}
