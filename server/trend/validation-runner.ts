import type { SqliteTrendRepository, TrendOutcome } from '../db/trend-repository.ts'
import type {
  ResolveTrendBaselineOutcomeInput,
  SqliteTrendValidationRepository,
  TrendBaseline,
} from '../db/trend-validation-repository.ts'
import { NYSE_CALENDAR_VERSION } from '../market/nyse-calendar.ts'
import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { BASELINE_RULE_VERSION } from './baselines.ts'
import { stableHash, TREND_RULE_VERSION, TREND_UNIVERSE_V1 } from './rules.ts'
import { replayNaiveBaselineHistory, type NaiveBaselineReplayEpisode } from './validation-replay.ts'
import {
  buildTrendValidationReport,
  type TrendValidationEpisode,
  type TrendValidationHorizon,
  type TrendValidationOutcome,
  type TrendValidationReport,
} from './validation-report.ts'

export const TREND_VALIDATION_COHORT_VERSION = 'price-trend-fixed-cohort-v1' as const
export const TREND_OUTCOME_METHOD_VERSION = 'close-to-close-adjusted-v1' as const
export const TREND_VALIDATION_MINIMUM_SESSIONS = 504 as const

export interface RunTrendValidationInput {
  readonly trendRepository: SqliteTrendRepository
  readonly validationRepository: SqliteTrendValidationRepository
  readonly bars: BarsBySymbol
  readonly from: string
  readonly to: string
  readonly generatedAt: string
}

export interface RunTrendValidationResult {
  readonly runState: 'COMPLETED' | 'ALREADY_COMPLETED'
  readonly runId: string
  readonly baselineEpisodes: number
  readonly baselineOutcomesResolved: number
  readonly report: TrendValidationReport
}

export function runTrendValidation(input: RunTrendValidationInput): RunTrendValidationResult {
  const replay = replayNaiveBaselineHistory({ bars: input.bars, from: input.from, to: input.to })
  if (replay.completeSpySessions < 1) throw new Error('validation range contains no complete SPY sessions')
  validateTimestamp(input.generatedAt)
  ensureUniverse(input)

  const config = Object.freeze({
    cohortVersion: TREND_VALIDATION_COHORT_VERSION,
    universeVersion: TREND_UNIVERSE_V1.version,
    symbols: TREND_UNIVERSE_V1.candidates,
    ruleVersion: TREND_RULE_VERSION,
    baselineVersion: BASELINE_RULE_VERSION,
    outcomeMethodVersion: TREND_OUTCOME_METHOD_VERSION,
    calendarVersion: NYSE_CALENDAR_VERSION,
    from: input.from,
    to: input.to,
  })
  const configJson = JSON.stringify(config)
  const configHash = stableHash(config)
  const corpusHash = stableHash(input.bars)
  const replayKey = stableHash({ configHash, corpusHash })
  const runId = `trend-validation-${replayKey.slice(0, 40)}`
  const claim = input.validationRepository.claimRun({
    id: runId,
    replayKey,
    cohortVersion: TREND_VALIDATION_COHORT_VERSION,
    universeVersionId: TREND_UNIVERSE_V1.version,
    startSessionDate: input.from,
    endSessionDate: input.to,
    startedAt: input.generatedAt,
    sessionsRequested: replay.completeSpySessions,
    ruleVersion: TREND_RULE_VERSION,
    baselineVersion: BASELINE_RULE_VERSION,
    outcomeMethodVersion: TREND_OUTCOME_METHOD_VERSION,
    calendarVersion: NYSE_CALENDAR_VERSION,
    configJson,
    configSha256: configHash,
    inputWatermark: `${latestTimestamp(input.bars, input.to)}#${corpusHash}`,
  })
  if (claim.state === 'ALREADY_RUNNING') throw new Error('matching validation run is already running')
  if (claim.state === 'ALREADY_COMPLETED') {
    const saved = input.validationRepository.findReport(claim.run.id)
    if (!saved) throw new Error('completed validation run is missing its report')
    return Object.freeze({
      runState: 'ALREADY_COMPLETED',
      runId: claim.run.id,
      baselineEpisodes: input.validationRepository.listBaselineEpisodes({
        validationRunId: claim.run.id,
        limit: 10_000,
      }).length,
      baselineOutcomesResolved: input.validationRepository.readRunBundle(claim.run.id)?.outcomes
        .filter((outcome) => outcome.status === 'RESOLVED').length ?? 0,
      report: JSON.parse(saved.reportJson) as TrendValidationReport,
    })
  }

  try {
    const persisted = persistBaselines(input, claim.run.id, replay.episodes)
    const report = buildReport(input, replay.completeSpySessions, replay.episodes)
    input.validationRepository.appendReport({
      id: `trend-report-${report.contentHash.slice(0, 40)}`,
      reportKey: stableHash({ runId: claim.run.id, contentHash: report.contentHash }),
      validationRunId: claim.run.id,
      status: report.status === 'READY_FOR_REVIEW' ? 'READY' : 'INSUFFICIENT_SAMPLE',
      generatedAt: input.generatedAt,
      minimumSessions: TREND_VALIDATION_MINIMUM_SESSIONS,
      observedSessions: replay.completeSpySessions,
      reportJson: JSON.stringify(report),
      snapshotSha256: report.contentHash,
    })
    input.validationRepository.completeRun(claim.run.id, input.generatedAt, replay.completeSpySessions)
    return Object.freeze({
      runState: 'COMPLETED',
      runId: claim.run.id,
      baselineEpisodes: persisted.episodes,
      baselineOutcomesResolved: persisted.resolved,
      report,
    })
  } catch (error) {
    try {
      input.validationRepository.failRun(
        claim.run.id,
        input.generatedAt,
        error instanceof Error ? error.message.slice(0, 500) : 'validation failed',
      )
    } catch { /* Preserve the original failure. */ }
    throw error
  }
}

function persistBaselines(
  input: RunTrendValidationInput,
  runId: string,
  episodes: readonly NaiveBaselineReplayEpisode[],
): Readonly<{ episodes: number; resolved: number }> {
  let inserted = 0
  const resolutions: ResolveTrendBaselineOutcomeInput[] = []
  for (const episode of episodes) {
    const stockEntryClose = closeFor(input.bars[episode.symbol] ?? [], episode.openedSessionDate)
    const spyEntryClose = closeFor(input.bars.SPY ?? [], episode.openedSessionDate)
    if (stockEntryClose === undefined || spyEntryClose === undefined) continue
    const saved = input.validationRepository.appendBaselineEpisode({
      id: `baseline-${episode.episodeId.slice(0, 48)}`,
      episodeKey: episode.episodeId,
      validationRunId: runId,
      cohortVersion: TREND_VALIDATION_COHORT_VERSION,
      baseline: episode.baseline,
      baselineVersion: BASELINE_RULE_VERSION,
      symbol: episode.symbol,
      openedSessionDate: episode.openedSessionDate,
      openedAt: `${episode.openedSessionDate}T23:59:00.000Z`,
      stockEntryClose,
      spyEntryClose,
      evidenceJson: JSON.stringify({ snapshotHash: episode.snapshotHash }),
      snapshotSha256: episode.snapshotHash,
    })
    if (saved.inserted) inserted += 1
    for (const outcome of episode.outcomes) {
      if (outcome.status !== 'RESOLVED' || !outcome.targetSessionDate) continue
      const stockClose = closeFor(input.bars[episode.symbol] ?? [], outcome.targetSessionDate)
      const spyClose = closeFor(input.bars.SPY ?? [], outcome.targetSessionDate)
      if (stockClose === undefined || spyClose === undefined) continue
      resolutions.push({
        episodeId: saved.episode.id,
        horizon: outcome.horizon,
        resolvedAt: input.generatedAt,
        targetSessionDate: outcome.targetSessionDate,
        stockClose,
        spyClose,
        stockReturnPct: outcome.stockReturnPct as number,
        spyReturnPct: outcome.spyReturnPct as number,
        excessReturnPct: outcome.excessReturnPct as number,
      })
    }
  }
  let resolved = 0
  for (let offset = 0; offset < resolutions.length; offset += 1_000) {
    resolved += input.validationRepository.resolveOutcomeBatch(resolutions.slice(offset, offset + 1_000))
  }
  return Object.freeze({ episodes: inserted, resolved })
}

function buildReport(
  input: RunTrendValidationInput,
  completeSpySessions: number,
  baselineEpisodes: readonly NaiveBaselineReplayEpisode[],
): TrendValidationReport {
  const trendEpisodes = input.trendRepository.listEpisodes({ ruleVersion: TREND_RULE_VERSION, limit: 10_000 })
    .filter((episode) => episode.openedSessionDate >= input.from && episode.openedSessionDate <= input.to)
    .map((episode): TrendValidationEpisode => ({
      episodeId: episode.id,
      symbol: episode.symbol,
      outcomes: outcomeRecord(input.trendRepository.listOutcomes(episode.id)),
    }))
  const baselineCohort = (baseline: TrendBaseline): readonly TrendValidationEpisode[] => baselineEpisodes
    .filter((episode) => episode.baseline === baseline)
    .map((episode) => ({
      episodeId: episode.episodeId,
      symbol: episode.symbol,
      outcomes: outcomeRecord(episode.outcomes),
    }))
  return buildTrendValidationReport({
    coverage: {
      from: input.from,
      to: input.to,
      completeSpySessions,
      expectedSpySessions: completeSpySessions,
    },
    cohorts: [
      { cohort: 'TREND', episodes: trendEpisodes },
      { cohort: 'BASELINE_SMA20', episodes: baselineCohort('CLOSE_ABOVE_SMA20') },
      { cohort: 'BASELINE_RS20', episodes: baselineCohort('POSITIVE_RS20_VS_SPY') },
    ],
  })
}

function outcomeRecord(
  outcomes: readonly Pick<TrendOutcome, 'horizon' | 'status' | 'stockReturnPct' | 'spyReturnPct' | 'excessReturnPct'>[],
): Readonly<Record<TrendValidationHorizon, TrendValidationOutcome>> {
  const byHorizon = new Map(outcomes.map((outcome) => [outcome.horizon, outcome]))
  return Object.freeze(Object.fromEntries(['5D', '20D', '60D'].map((horizon) => {
    const outcome = byHorizon.get(horizon as TrendValidationHorizon)
    const status = outcome?.status === 'RESOLVED' ? 'RESOLVED' : 'PENDING'
    return [horizon, Object.freeze({
      status,
      stockReturn: status === 'RESOLVED' ? outcome?.stockReturnPct ?? null : null,
      spyReturn: status === 'RESOLVED' ? outcome?.spyReturnPct ?? null : null,
      excessReturn: status === 'RESOLVED' ? outcome?.excessReturnPct ?? null : null,
    })]
  })) as Record<TrendValidationHorizon, TrendValidationOutcome>)
}

function ensureUniverse(input: RunTrendValidationInput): void {
  input.trendRepository.createUniverseVersion({
    id: TREND_UNIVERSE_V1.version,
    symbols: TREND_UNIVERSE_V1.candidates,
    benchmarkSymbol: TREND_UNIVERSE_V1.benchmarks[0],
    sectorBenchmarkSymbol: TREND_UNIVERSE_V1.benchmarks[1],
    configSha256: stableHash(TREND_UNIVERSE_V1),
    createdAt: input.generatedAt,
  })
}

function closeFor(bars: readonly MarketBar[], sessionDate: string): number | undefined {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]
    if (bar?.timestamp.slice(0, 10) === sessionDate) return bar.close
  }
  return undefined
}

function latestTimestamp(bars: BarsBySymbol, cutoff: string): string {
  return Object.values(bars).flatMap((series) => series)
    .map((bar) => bar.timestamp)
    .filter((timestamp) => timestamp.slice(0, 10) <= cutoff)
    .sort().at(-1) ?? cutoff
}

function validateTimestamp(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error('generatedAt must be an ISO UTC timestamp')
  }
}
