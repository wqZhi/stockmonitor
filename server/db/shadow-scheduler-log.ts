import type { DatabaseSync } from 'node:sqlite'

export type ShadowSchedulerRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED'
export type ShadowSchedulerErrorCode =
  | 'SHADOW_SAMPLE_FAILED'
  | 'UPSTREAM_TIMEOUT'
  | 'INCOMPLETE_SHADOW_BATCH'
  | 'LEASE_LOST'
export type ShadowSchedulerSkipReason =
  | 'MARKET_CLOSED'
  | 'OUTSIDE_SESSION'
  | 'CALENDAR_UNKNOWN'
  | 'PREVIOUS_RUN_ACTIVE'
  | 'NO_NEW_INPUT'

export interface ShadowSchedulerLeaseToken {
  readonly ownerId: string
  readonly generation: number
}

export interface ShadowSchedulerRun {
  readonly id: number
  readonly cycleKey: string
  readonly scheduledAt: string
  readonly startedAt: string
  readonly heartbeatAt: string
  readonly completedAt: string | null
  readonly status: ShadowSchedulerRunStatus
  readonly skipReason: string | null
  readonly errorMessage: string | null
  readonly expectedEvaluations: number
  readonly persistedEvaluations: number
  readonly ruleVersion: string
  readonly inputWatermark: string
  readonly ownerId: string
  readonly leaseGeneration: number
}

export interface ClaimShadowSchedulerRunInput {
  readonly cycleKey: string
  readonly scheduledAt: string
  readonly startedAt: string
  readonly expectedEvaluations: number
  readonly ruleVersion: string
  readonly inputWatermark: string
  readonly leaseToken: ShadowSchedulerLeaseToken
}

export interface ShadowSchedulerRunClaim {
  readonly claimed: boolean
  readonly run?: ShadowSchedulerRun
}

const ERROR_CODES = new Set<ShadowSchedulerErrorCode>([
  'SHADOW_SAMPLE_FAILED', 'UPSTREAM_TIMEOUT', 'INCOMPLETE_SHADOW_BATCH', 'LEASE_LOST',
])
const SKIP_REASONS = new Set<ShadowSchedulerSkipReason>([
  'MARKET_CLOSED', 'OUTSIDE_SESSION', 'CALENDAR_UNKNOWN', 'PREVIOUS_RUN_ACTIVE', 'NO_NEW_INPUT',
])

const RUN_COLUMNS = `
  id, cycle_key AS cycleKey, scheduled_at AS scheduledAt, started_at AS startedAt,
  heartbeat_at AS heartbeatAt, completed_at AS completedAt, status,
  skip_reason AS skipReason, error_message AS errorMessage,
  expected_evaluations AS expectedEvaluations, persisted_evaluations AS persistedEvaluations,
  rule_version AS ruleVersion, input_watermark AS inputWatermark,
  owner_id AS ownerId, lease_generation AS leaseGeneration
`

function requireIso(value: string, name: string): void {
  if (new Date(value).toISOString() !== value) throw new Error(`${name} must be a canonical ISO timestamp`)
}

function requireBounded(value: string, name: string, max: number): void {
  if (value.length === 0 || value.length > max) throw new Error(`${name} must be at most ${max} characters`)
}

function requireToken(token: ShadowSchedulerLeaseToken): void {
  requireBounded(token.ownerId, 'ownerId', 128)
  if (!Number.isSafeInteger(token.generation) || token.generation < 1) {
    throw new Error('generation must be a positive integer')
  }
}

function findRun(db: DatabaseSync, cycleKey: string): ShadowSchedulerRun | undefined {
  const row = db.prepare(`SELECT ${RUN_COLUMNS} FROM shadow_scheduler_runs WHERE cycle_key = ?`)
    .get(cycleKey) as ShadowSchedulerRun | undefined
  return row ? { ...row } : undefined
}

export function claimShadowSchedulerRun(db: DatabaseSync, input: ClaimShadowSchedulerRunInput): ShadowSchedulerRunClaim {
  requireIso(input.cycleKey, 'cycleKey')
  requireIso(input.scheduledAt, 'scheduledAt')
  requireIso(input.startedAt, 'startedAt')
  if (input.startedAt < input.scheduledAt) throw new Error('startedAt must not precede scheduledAt')
  if (!Number.isSafeInteger(input.expectedEvaluations) || input.expectedEvaluations < 0) {
    throw new Error('expectedEvaluations must be a non-negative integer')
  }
  requireBounded(input.ruleVersion, 'ruleVersion', 128)
  requireBounded(input.inputWatermark, 'inputWatermark', 512)
  requireToken(input.leaseToken)
  const result = db.prepare(`
    INSERT OR IGNORE INTO shadow_scheduler_runs (
      cycle_key, scheduled_at, started_at, heartbeat_at, status,
      expected_evaluations, persisted_evaluations, rule_version, input_watermark,
      owner_id, lease_generation
    )
    SELECT ?, ?, ?, ?, 'RUNNING', ?, 0, ?, ?, ?, ?
    FROM shadow_scheduler_lease
    WHERE singleton_id = 1 AND owner_id = ? AND generation = ? AND expires_at > ?
  `).run(
    input.cycleKey, input.scheduledAt, input.startedAt, input.startedAt,
    input.expectedEvaluations, input.ruleVersion, input.inputWatermark,
    input.leaseToken.ownerId, input.leaseToken.generation,
    input.leaseToken.ownerId, input.leaseToken.generation, input.startedAt,
  )
  return { claimed: Number(result.changes) === 1, run: findRun(db, input.cycleKey) }
}

interface RunHeartbeatInput {
  readonly cycleKey: string
  readonly heartbeatAt: string
  readonly leaseToken: ShadowSchedulerLeaseToken
}

export function heartbeatShadowSchedulerRun(db: DatabaseSync, input: RunHeartbeatInput): boolean {
  requireIso(input.heartbeatAt, 'heartbeatAt')
  requireToken(input.leaseToken)
  const result = db.prepare(`
    UPDATE shadow_scheduler_runs SET heartbeat_at = ?
    WHERE cycle_key = ? AND status = 'RUNNING' AND owner_id = ? AND lease_generation = ?
      AND heartbeat_at <= ? AND EXISTS (
        SELECT 1 FROM shadow_scheduler_lease
        WHERE singleton_id = 1 AND owner_id = ? AND generation = ? AND expires_at > ?
      )
  `).run(input.heartbeatAt, input.cycleKey, input.leaseToken.ownerId, input.leaseToken.generation,
    input.heartbeatAt, input.leaseToken.ownerId, input.leaseToken.generation, input.heartbeatAt)
  return Number(result.changes) === 1
}

interface TerminalRunInput {
  readonly cycleKey: string
  readonly completedAt: string
  readonly leaseToken: ShadowSchedulerLeaseToken
}

export interface CompleteShadowSchedulerRunInput extends TerminalRunInput {
  readonly persistedEvaluations: number
  readonly inputWatermark?: string
}

export function completeShadowSchedulerRun(db: DatabaseSync, input: CompleteShadowSchedulerRunInput): boolean {
  requireIso(input.completedAt, 'completedAt')
  requireToken(input.leaseToken)
  if (input.inputWatermark !== undefined) requireBounded(input.inputWatermark, 'inputWatermark', 512)
  const result = db.prepare(`
    UPDATE shadow_scheduler_runs
    SET status = 'COMPLETED', completed_at = ?, persisted_evaluations = ?,
        input_watermark = COALESCE(?, input_watermark)
    WHERE cycle_key = ? AND status = 'RUNNING' AND owner_id = ? AND lease_generation = ?
      AND heartbeat_at <= ? AND expected_evaluations = ?
      AND EXISTS (SELECT 1 FROM shadow_scheduler_lease
        WHERE singleton_id = 1 AND owner_id = ? AND generation = ? AND expires_at > ?)
  `).run(input.completedAt, input.persistedEvaluations, input.inputWatermark ?? null,
    input.cycleKey, input.leaseToken.ownerId, input.leaseToken.generation,
    input.completedAt, input.persistedEvaluations,
    input.leaseToken.ownerId, input.leaseToken.generation, input.completedAt)
  return Number(result.changes) === 1
}

export interface FailShadowSchedulerRunInput extends TerminalRunInput {
  readonly persistedEvaluations: number
  readonly sanitizedError: ShadowSchedulerErrorCode
}

export function failShadowSchedulerRun(db: DatabaseSync, input: FailShadowSchedulerRunInput): boolean {
  requireIso(input.completedAt, 'completedAt')
  requireToken(input.leaseToken)
  if (!ERROR_CODES.has(input.sanitizedError)) throw new Error('Unsupported scheduler error code')
  const result = db.prepare(`
    UPDATE shadow_scheduler_runs SET status = 'FAILED', completed_at = ?,
      persisted_evaluations = ?, error_message = ?
    WHERE cycle_key = ? AND status = 'RUNNING' AND owner_id = ? AND lease_generation = ?
      AND heartbeat_at <= ? AND persisted_evaluations <= expected_evaluations
      AND EXISTS (SELECT 1 FROM shadow_scheduler_lease
        WHERE singleton_id = 1 AND owner_id = ? AND generation = ? AND expires_at > ?)
  `).run(input.completedAt, input.persistedEvaluations, input.sanitizedError, input.cycleKey,
    input.leaseToken.ownerId, input.leaseToken.generation, input.completedAt,
    input.leaseToken.ownerId, input.leaseToken.generation, input.completedAt)
  return Number(result.changes) === 1
}

export interface SkipShadowSchedulerRunInput extends TerminalRunInput {
  readonly reason: ShadowSchedulerSkipReason
  readonly inputWatermark?: string
}

export function skipShadowSchedulerRun(db: DatabaseSync, input: SkipShadowSchedulerRunInput): boolean {
  requireIso(input.completedAt, 'completedAt')
  requireToken(input.leaseToken)
  if (!SKIP_REASONS.has(input.reason)) throw new Error('Unsupported scheduler skip reason')
  if (input.inputWatermark !== undefined) requireBounded(input.inputWatermark, 'inputWatermark', 512)
  const result = db.prepare(`
    UPDATE shadow_scheduler_runs SET status = 'SKIPPED', completed_at = ?, skip_reason = ?,
      input_watermark = COALESCE(?, input_watermark)
    WHERE cycle_key = ? AND status = 'RUNNING' AND owner_id = ? AND lease_generation = ?
      AND heartbeat_at <= ? AND EXISTS (SELECT 1 FROM shadow_scheduler_lease
        WHERE singleton_id = 1 AND owner_id = ? AND generation = ? AND expires_at > ?)
  `).run(input.completedAt, input.reason, input.inputWatermark ?? null,
    input.cycleKey, input.leaseToken.ownerId,
    input.leaseToken.generation, input.completedAt, input.leaseToken.ownerId,
    input.leaseToken.generation, input.completedAt)
  return Number(result.changes) === 1
}

export function getLatestShadowSchedulerRun(db: DatabaseSync): ShadowSchedulerRun | undefined {
  const row = db.prepare(`SELECT ${RUN_COLUMNS} FROM shadow_scheduler_runs ORDER BY started_at DESC, id DESC LIMIT 1`)
    .get() as ShadowSchedulerRun | undefined
  return row ? { ...row } : undefined
}

export function getLatestCompletedInputWatermark(
  db: DatabaseSync,
  ruleVersion: string,
): string | undefined {
  requireBounded(ruleVersion, 'ruleVersion', 128)
  const row = db.prepare(`SELECT input_watermark AS inputWatermark
    FROM shadow_scheduler_runs
    WHERE status = 'COMPLETED' AND rule_version = ?
    ORDER BY completed_at DESC, id DESC LIMIT 1`).get(ruleVersion) as { inputWatermark: string } | undefined
  return row?.inputWatermark
}

export function listStaleShadowSchedulerRuns(db: DatabaseSync, staleBefore: string): readonly ShadowSchedulerRun[] {
  requireIso(staleBefore, 'staleBefore')
  const rows = db.prepare(`SELECT ${RUN_COLUMNS} FROM shadow_scheduler_runs
    WHERE status = 'RUNNING' AND heartbeat_at < ? ORDER BY heartbeat_at ASC, id ASC`)
    .all(staleBefore) as unknown as readonly ShadowSchedulerRun[]
  return rows.map((row) => ({ ...row }))
}

export interface ClaimShadowSchedulerLeaseInput {
  readonly ownerId: string
  readonly now: string
  readonly expiresAt: string
}
export type ShadowSchedulerLeaseClaim =
  | { readonly claimed: true; readonly token: ShadowSchedulerLeaseToken }
  | { readonly claimed: false; readonly token?: undefined }

export function claimShadowSchedulerLease(db: DatabaseSync, input: ClaimShadowSchedulerLeaseInput): ShadowSchedulerLeaseClaim {
  requireBounded(input.ownerId, 'ownerId', 128)
  requireIso(input.now, 'now')
  requireIso(input.expiresAt, 'expiresAt')
  if (input.expiresAt <= input.now) throw new Error('expiresAt must be later than now')
  const row = db.prepare(`
    INSERT INTO shadow_scheduler_lease (
      singleton_id, owner_id, acquired_at, heartbeat_at, expires_at, generation
    ) VALUES (1, ?, ?, ?, ?, 1)
    ON CONFLICT(singleton_id) DO UPDATE SET
      owner_id = excluded.owner_id,
      acquired_at = excluded.acquired_at,
      heartbeat_at = excluded.heartbeat_at,
      expires_at = excluded.expires_at,
      generation = shadow_scheduler_lease.generation + 1
    WHERE shadow_scheduler_lease.expires_at <= excluded.heartbeat_at
    RETURNING generation
  `).get(input.ownerId, input.now, input.now, input.expiresAt) as { generation: number } | undefined
  if (!row) return { claimed: false }
  db.prepare(`UPDATE shadow_scheduler_runs
    SET status = 'FAILED', completed_at = ?, error_message = 'LEASE_LOST'
    WHERE status = 'RUNNING' AND heartbeat_at <= ?
      AND (owner_id <> ? OR lease_generation <> ?)`)
    .run(input.now, input.now, input.ownerId, row.generation)
  return { claimed: true, token: { ownerId: input.ownerId, generation: row.generation } }
}

export interface HeartbeatShadowSchedulerLeaseInput {
  readonly leaseToken: ShadowSchedulerLeaseToken
  readonly heartbeatAt: string
  readonly expiresAt: string
}

export function heartbeatShadowSchedulerLease(db: DatabaseSync, input: HeartbeatShadowSchedulerLeaseInput): boolean {
  requireToken(input.leaseToken)
  requireIso(input.heartbeatAt, 'heartbeatAt')
  requireIso(input.expiresAt, 'expiresAt')
  if (input.expiresAt <= input.heartbeatAt) throw new Error('expiresAt must be later than heartbeatAt')
  const result = db.prepare(`UPDATE shadow_scheduler_lease SET heartbeat_at = ?, expires_at = ?
    WHERE singleton_id = 1 AND owner_id = ? AND generation = ?
      AND heartbeat_at <= ? AND expires_at > ?`)
    .run(input.heartbeatAt, input.expiresAt, input.leaseToken.ownerId,
      input.leaseToken.generation, input.heartbeatAt, input.heartbeatAt)
  return Number(result.changes) === 1
}

export function releaseShadowSchedulerLease(db: DatabaseSync, leaseToken: ShadowSchedulerLeaseToken): boolean {
  requireToken(leaseToken)
  // Preserve the row and generation so a later owner can only receive a higher token.
  const result = db.prepare(`UPDATE shadow_scheduler_lease SET expires_at = heartbeat_at
    WHERE singleton_id = 1 AND owner_id = ? AND generation = ?`)
    .run(leaseToken.ownerId, leaseToken.generation)
  return Number(result.changes) === 1
}
