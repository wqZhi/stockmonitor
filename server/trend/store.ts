import { randomUUID } from 'node:crypto'

import type { SqliteTrendRepository, TrendState } from '../db/trend-repository.ts'
import type { MarketBar } from '../providers/types.ts'
import type { TrendEvaluation } from './domain.ts'
import { resolveTrendOutcomes } from './outcomes.ts'
import type { TrendRunStore } from './runner.ts'
import {
  PRICE_TREND_MANIFEST_HASH,
  TREND_RULE_VERSION,
  TREND_UNIVERSE_V1,
  buildTrendRuleSnapshot,
  hashTrendSnapshot,
} from './rules.ts'

export function createSqliteTrendRunStore(
  repository: SqliteTrendRepository,
  createId: () => string = randomUUID,
): TrendRunStore {
  const store: TrendRunStore = {
    claimRun: ({ runDate, startedAt, ruleVersion, universeVersion }) => {
      repository.createUniverseVersion({
        id: universeVersion,
        symbols: TREND_UNIVERSE_V1.candidates,
        benchmarkSymbol: TREND_UNIVERSE_V1.benchmarks[0],
        sectorBenchmarkSymbol: TREND_UNIVERSE_V1.benchmarks[1],
        configSha256: PRICE_TREND_MANIFEST_HASH,
        createdAt: startedAt,
      })
      const ruleSnapshot = buildTrendRuleSnapshot()
      const ruleSnapshotJson = JSON.stringify(ruleSnapshot)
      const claim = repository.claimRun({
        id: createId(),
        cycleKey: `${runDate}:${universeVersion}`,
        sessionDate: runDate,
        universeVersionId: universeVersion,
        startedAt,
        ruleVersion,
        ruleSnapshotJson,
        snapshotSha256: hashTrendSnapshot({ runDate, universeVersion, ruleSnapshot }),
        inputWatermark: runDate,
      })
      if (claim.state === 'ALREADY_COMPLETED') return Object.freeze({ state: 'COMPLETED' as const })
      if (claim.state === 'ALREADY_RUNNING') return Object.freeze({ state: 'IN_PROGRESS' as const })
      return Object.freeze({ state: 'CLAIMED' as const, runId: claim.run.id })
    },
    previousState: (symbol) => {
      const open = repository.findOpenEpisode(symbol, TREND_RULE_VERSION)
      const observations = repository.listObservations({ symbol, ruleVersion: TREND_RULE_VERSION, limit: 10 })
      let qualifyingStreak = 0
      for (const observation of observations) {
        if (!allEvidencePassed(observation.evidenceJson)) break
        qualifyingStreak += 1
      }
      return Object.freeze({ previousPhase: toDomainPhase(open?.state), qualifyingStreak })
    },
    publish: (input) => {
      let observations = 0
      let episodesChanged = 0
      for (const evaluation of input.evaluations) {
        if (evaluation.eligibility.status !== 'ELIGIBLE') continue
        const marketBar = barForSession(input.bars[evaluation.symbol] ?? [], input.runDate)
        if (!marketBar) continue
        const appended = repository.appendObservation({
          runId: input.runId,
          symbol: evaluation.symbol,
          sessionDate: input.runDate,
          observedAt: input.collectedAt,
          marketDataAt: marketBar.timestamp,
          state: evaluation.phase,
          closePrice: marketBar.close,
          evidenceJson: JSON.stringify(evaluation),
          ruleVersion: evaluation.ruleVersion,
          snapshotSha256: evaluation.snapshotHash,
        })
        if (!appended.inserted) continue
        observations += 1
        const open = repository.findOpenEpisode(evaluation.symbol, evaluation.ruleVersion)
        if (!open) {
          if (!coreEvidencePassed(evaluation)) continue
          const episodeId = episodeKey(evaluation.symbol, input.runDate, evaluation.ruleVersion)
          const created = repository.createEpisode({
            id: episodeId,
            symbol: evaluation.symbol,
            ruleVersion: evaluation.ruleVersion,
            state: evaluation.phase,
            openedSessionDate: input.runDate,
            openedAt: input.collectedAt,
          })
          if (created.inserted) {
            const initialKey = `${created.episode.id}:${input.runDate}:${evaluation.phase}:INITIAL`
            repository.recordTransition({
              id: hashTrendSnapshot(initialKey).slice(0, 32),
              transitionKey: initialKey,
              episodeId: created.episode.id,
              observationId: appended.observation.id,
              fromState: null,
              toState: evaluation.phase,
              trigger: 'DAILY_PRICE_TREND_EVALUATION',
              reason: `首次形成；A–D 证据满足 ${evaluation.evidence.filter((item) => item.passed).length}/4`,
              recordedAt: input.collectedAt,
              ruleVersion: evaluation.ruleVersion,
              snapshotJson: JSON.stringify(evaluation),
              snapshotSha256: evaluation.snapshotHash,
            })
            repository.createOutcomePlaceholders(created.episode.id, input.collectedAt)
            episodesChanged += 1
          }
          continue
        }
        if (open.state === evaluation.phase) continue
        const transitionKey = `${open.id}:${input.runDate}:${evaluation.phase}`
        const transition = repository.recordTransition({
          id: hashTrendSnapshot(transitionKey).slice(0, 32),
          transitionKey,
          episodeId: open.id,
          observationId: appended.observation.id,
          fromState: open.state,
          toState: evaluation.phase,
          trigger: 'DAILY_PRICE_TREND_EVALUATION',
          reason: transitionReason(open.state, evaluation),
          recordedAt: input.collectedAt,
          ruleVersion: evaluation.ruleVersion,
          snapshotJson: JSON.stringify(evaluation),
          snapshotSha256: evaluation.snapshotHash,
        })
        if (transition.inserted) episodesChanged += 1
      }
      return Object.freeze({ observations, episodesChanged })
    },
    resolveOutcomes: ({ bars, asOfDate, resolvedAt }) => {
      const pending = repository.listPendingOutcomeContexts()
      const eligible = pending.filter((context) => context.openedSessionDate <= asOfDate)
      const byEpisode = new Map(eligible.map((context) => [context.episodeId, context]))
      const resolutions = [...byEpisode.values()].flatMap((context) => {
        const pendingHorizons = new Set(eligible
          .filter((item) => item.episodeId === context.episodeId)
          .map((item) => item.horizon))
        return resolveTrendOutcomes({
          openedSessionDate: context.openedSessionDate,
          stockBars: bars[context.symbol] ?? Object.freeze([]),
          spyBars: bars.SPY ?? Object.freeze([]),
          asOfDate,
        }).flatMap((outcome) => outcome.status === 'RESOLVED' && pendingHorizons.has(outcome.horizon)
          ? [Object.freeze({
            episodeId: context.episodeId,
            horizon: outcome.horizon,
            resolvedAt,
            targetSessionDate: outcome.targetSessionDate as string,
            stockReturnPct: outcome.stockReturnPct as number,
            spyReturnPct: outcome.spyReturnPct as number,
            excessReturnPct: outcome.excessReturnPct as number,
          })]
          : [])
      })
      return repository.resolveOutcomeBatch(resolutions)
    },
    completeRun: (input) => repository.completeRun(
      input.runId, input.completedAt, input.observations, input.episodesChanged,
    ),
    failRun: (input) => repository.failRun(input.runId, input.failedAt, input.errorCode),
  }
  return Object.freeze(store)
}

function toDomainPhase(state: TrendState | undefined): TrendEvaluation['phase'] | undefined {
  return state === 'FORMING' || state === 'CONFIRMED' || state === 'EXTENDED' || state === 'FADED'
    ? state : undefined
}

function coreEvidencePassed(evaluation: TrendEvaluation): boolean {
  const byDimension = new Map(evaluation.evidence.map((item) => [item.dimension, item.passed]))
  return byDimension.get('STRUCTURE') === true && byDimension.get('RELATIVE_STRENGTH') === true
}

function allEvidencePassed(evidenceJson: string): boolean {
  try {
    const parsed = JSON.parse(evidenceJson) as { evidence?: Array<{ passed?: unknown }> }
    return Array.isArray(parsed.evidence) && parsed.evidence.length === 4
      && parsed.evidence.every((item) => item.passed === true)
  } catch {
    return false
  }
}

function barForSession(bars: readonly MarketBar[], sessionDate: string): MarketBar | undefined {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]
    if (bar?.timestamp.slice(0, 10) === sessionDate) return bar
  }
  return undefined
}

function episodeKey(symbol: string, sessionDate: string, ruleVersion: string): string {
  return `trend-${symbol}-${sessionDate}-${hashTrendSnapshot(ruleVersion).slice(0, 12)}`
}

function transitionReason(previous: TrendState, evaluation: TrendEvaluation): string {
  const passed = evaluation.evidence.filter((item) => item.passed).length
  return `${previous} → ${evaluation.phase}；A–D 证据满足 ${passed}/4`
}
