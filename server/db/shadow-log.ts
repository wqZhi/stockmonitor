import type { DatabaseSync } from 'node:sqlite'

import type { CoreAssetId, Direction, SectorVote, SignalStage } from '../../src/types.ts'
import type { ShadowSignalDiagnostic } from '../market/shadowSignal.ts'

export interface ShadowPreviousState {
  readonly direction: Direction
  readonly stage: SignalStage
  readonly loggedAt: string
  readonly marketDataAt?: string
  readonly votes?: readonly SectorVote[]
}

export interface RecordShadowEvaluationInput {
  readonly asset: CoreAssetId
  readonly evaluatedAt: string
  readonly ruleVersion: string
  readonly diagnostic: ShadowSignalDiagnostic
  readonly schedulerRunId?: number
  readonly leaseGeneration?: number
}

export function getLatestShadowState(
  db: DatabaseSync,
  asset: CoreAssetId,
  ruleVersion: string,
): ShadowPreviousState | undefined {
  const row = db.prepare(`
    SELECT candidate_direction AS direction, candidate_stage AS stage, evaluated_at AS loggedAt,
      candidate_market_data_at AS marketDataAt, candidate_votes_json AS votesJson
    FROM shadow_evaluations
    WHERE asset = ? AND rule_version = ? AND evaluation_status = 'COMPUTED'
    ORDER BY id DESC
    LIMIT 1
  `).get(asset, ruleVersion) as ShadowPreviousRow | undefined
  return parseShadowPreviousState(row)
}

export function getLatestCompletedSchedulerShadowState(
  db: DatabaseSync,
  asset: CoreAssetId,
  ruleVersion: string,
): ShadowPreviousState | undefined {
  const row = db.prepare(`
    SELECT evaluation.candidate_direction AS direction,
      evaluation.candidate_stage AS stage,
      evaluation.evaluated_at AS loggedAt,
      evaluation.candidate_market_data_at AS marketDataAt,
      evaluation.candidate_votes_json AS votesJson
    FROM shadow_evaluations evaluation
    JOIN shadow_scheduler_runs run ON run.id = evaluation.scheduler_run_id
    WHERE evaluation.asset = ?
      AND evaluation.rule_version = ?
      AND evaluation.evaluation_status = 'COMPUTED'
      AND evaluation.evaluation_source = 'SCHEDULER'
      AND run.status = 'COMPLETED'
      AND run.persisted_evaluations = run.expected_evaluations
    ORDER BY evaluation.id DESC
    LIMIT 1
  `).get(asset, ruleVersion) as ShadowPreviousRow | undefined
  return parseShadowPreviousState(row)
}

interface ShadowPreviousRow {
  readonly direction: Direction
  readonly stage: SignalStage
  readonly loggedAt: string
  readonly marketDataAt?: string | null
  readonly votesJson?: string | null
}

function parseShadowPreviousState(row: ShadowPreviousRow | undefined): ShadowPreviousState | undefined {
  if (!row) return undefined
  let votes: readonly SectorVote[] | undefined
  if (row.votesJson) {
    try {
      const parsed = JSON.parse(row.votesJson) as unknown
      if (Array.isArray(parsed)) votes = parsed as readonly SectorVote[]
    } catch {
      votes = undefined
    }
  }
  return {
    direction: row.direction,
    stage: row.stage,
    loggedAt: row.loggedAt,
    ...(row.marketDataAt ? { marketDataAt: row.marketDataAt } : {}),
    ...(votes ? { votes } : {}),
  }
}

export function recordShadowEvaluation(
  db: DatabaseSync,
  input: RecordShadowEvaluationInput,
): number {
  if ((input.schedulerRunId === undefined) !== (input.leaseGeneration === undefined)) {
    throw new Error('Scheduler shadow metadata must include both run id and lease generation')
  }
  const { diagnostic } = input
  const result = db.prepare(`
    INSERT INTO shadow_evaluations (
      evaluated_at, asset, legacy_direction, legacy_stage,
      candidate_direction, candidate_stage, evaluation_status, error_code, matches_legacy,
      data_quality_status, confirmation_allowed, capability_coverage,
      rule_validation_status, differences_json, rule_version,
      scheduler_run_id, evaluation_source, lease_generation,
      candidate_market_data_at, candidate_votes_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.evaluatedAt,
    input.asset,
    diagnostic.legacy.direction,
    diagnostic.legacy.stage,
    diagnostic.candidate.direction,
    diagnostic.candidate.stage,
    diagnostic.evaluationStatus,
    diagnostic.errorCode ?? null,
    diagnostic.matchesLegacy ? 1 : 0,
    diagnostic.dataQuality.status,
    diagnostic.dataQuality.allowsNewConfirmation ? 1 : 0,
    diagnostic.capabilityCoverage,
    diagnostic.ruleValidationStatus,
    JSON.stringify(diagnostic.differences),
    input.ruleVersion,
    input.schedulerRunId ?? null,
    input.schedulerRunId === undefined ? 'DASHBOARD' : 'SCHEDULER',
    input.leaseGeneration ?? null,
    input.diagnostic.candidateObservation?.marketDataAt ?? null,
    input.diagnostic.candidateObservation ? JSON.stringify(input.diagnostic.candidateObservation.votes) : null,
  )
  return Number(result.lastInsertRowid)
}
