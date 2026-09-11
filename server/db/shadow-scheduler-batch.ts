import type { DatabaseSync } from 'node:sqlite'

import type { CoreAssetId } from '../../src/types.ts'
import { recordShadowEvaluation, type RecordShadowEvaluationInput } from './shadow-log.ts'
import type { ShadowSchedulerLeaseToken } from './shadow-scheduler-log.ts'

export interface PublishShadowSchedulerBatchInput {
  readonly cycleKey: string
  readonly completedAt: string
  readonly inputWatermark: string
  readonly leaseToken: ShadowSchedulerLeaseToken
  readonly evaluations: readonly RecordShadowEvaluationInput[]
}

export type PublishShadowSchedulerBatchResult =
  | { readonly published: true; readonly runId: number }
  | {
      readonly published: false
      readonly reason: 'INVALID_BATCH' | 'LEASE_LOST' | 'RUN_NOT_CLAIMED' | 'PERSISTENCE_FAILED'
    }

const REQUIRED_ASSETS = new Set<CoreAssetId>(['SPY', 'QQQ', 'SMH'])

function validBatch(input: PublishShadowSchedulerBatchInput): boolean {
  if (input.evaluations.length !== REQUIRED_ASSETS.size) return false
  const assets = new Set(input.evaluations.map(({ asset }) => asset))
  if (assets.size !== REQUIRED_ASSETS.size || [...assets].some((asset) => !REQUIRED_ASSETS.has(asset))) return false
  if (input.inputWatermark.length === 0 || input.inputWatermark.length > 512) return false
  try {
    return new Date(input.completedAt).toISOString() === input.completedAt
  } catch {
    return false
  }
}

export function publishShadowSchedulerBatch(
  db: DatabaseSync,
  input: PublishShadowSchedulerBatchInput,
): PublishShadowSchedulerBatchResult {
  if (!validBatch(input)) return { published: false, reason: 'INVALID_BATCH' }

  let transactionStarted = false
  try {
    db.exec('BEGIN IMMEDIATE')
    transactionStarted = true
    const run = db.prepare(`
      SELECT id, rule_version AS ruleVersion
      FROM shadow_scheduler_runs
      WHERE cycle_key = ? AND status = 'RUNNING' AND expected_evaluations = 3
        AND owner_id = ? AND lease_generation = ?
    `).get(
      input.cycleKey,
      input.leaseToken.ownerId,
      input.leaseToken.generation,
    ) as { readonly id: number; readonly ruleVersion: string } | undefined
    if (!run) {
      const recovered = db.prepare(`SELECT status, error_message AS errorMessage
        FROM shadow_scheduler_runs WHERE cycle_key = ?`).get(input.cycleKey) as {
          readonly status: string
          readonly errorMessage: string | null
        } | undefined
      db.exec('ROLLBACK')
      return recovered?.status === 'FAILED' && recovered.errorMessage === 'LEASE_LOST'
        ? { published: false, reason: 'LEASE_LOST' }
        : { published: false, reason: 'RUN_NOT_CLAIMED' }
    }

    const lease = db.prepare(`
      SELECT 1 AS active FROM shadow_scheduler_lease
      WHERE singleton_id = 1 AND owner_id = ? AND generation = ? AND expires_at > ?
    `).get(
      input.leaseToken.ownerId,
      input.leaseToken.generation,
      input.completedAt,
    ) as { readonly active: number } | undefined
    if (!lease) {
      db.exec('ROLLBACK')
      return { published: false, reason: 'LEASE_LOST' }
    }
    if (input.evaluations.some(({ ruleVersion }) => ruleVersion !== run.ruleVersion)) {
      db.exec('ROLLBACK')
      return { published: false, reason: 'INVALID_BATCH' }
    }

    for (const evaluation of input.evaluations) {
      recordShadowEvaluation(db, {
        ...evaluation,
        schedulerRunId: run.id,
        leaseGeneration: input.leaseToken.generation,
      })
    }
    const completed = db.prepare(`
      UPDATE shadow_scheduler_runs
      SET status = 'COMPLETED', completed_at = ?, persisted_evaluations = 3,
          input_watermark = ?
      WHERE id = ? AND status = 'RUNNING' AND owner_id = ? AND lease_generation = ?
    `).run(
      input.completedAt,
      input.inputWatermark,
      run.id,
      input.leaseToken.ownerId,
      input.leaseToken.generation,
    )
    if (Number(completed.changes) !== 1) throw new Error('RUN_COMPLETION_REJECTED')
    db.exec('COMMIT')
    return { published: true, runId: run.id }
  } catch {
    if (transactionStarted) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // The transaction may already have been rolled back by SQLite.
      }
    }
    return { published: false, reason: 'PERSISTENCE_FAILED' }
  }
}
