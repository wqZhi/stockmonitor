import type { DatabaseSync } from 'node:sqlite'

import { parseExitRule, type ExitRule } from '../radar/exit-rules.ts'

export type RadarProtocol = 'SWING' | 'LONG'
export type RadarCommitmentEventKind = 'REVIEW' | 'EXIT_RULE_TRIGGERED' | 'CLOSED'
export type ThesisState = 'HOLDS' | 'WEAKENED' | 'BROKEN'

export interface RecordCommitmentInput {
  readonly id: string
  readonly ticker: string
  readonly protocol: RadarProtocol
  readonly detector: string
  readonly detectorVersion: string
  readonly committedAt: string
  readonly entrySessionDate: string
  readonly entryPrice: number
  /** Why this is being entered. Free text: a judgement, never machine-scored. */
  readonly thesis: string
  /** What fact would prove the thesis wrong. Also free text, and also never auto-evaluated. */
  readonly invalidation: string
  readonly exitRule: ExitRule
  readonly reviewIntervalDays: number
  /** The candidate facts as shown at entry, so a later scorecard can replay the decision. */
  readonly candidateSnapshot: Readonly<Record<string, unknown>>
}

export interface AppendCommitmentEventInput {
  readonly commitmentId: string
  readonly kind: RadarCommitmentEventKind
  readonly occurredAt: string
  readonly sessionDate?: string
  readonly thesisState?: ThesisState
  readonly price?: number
  readonly note?: string
  readonly detail?: Readonly<Record<string, unknown>>
}

export type CommitmentCheckStatus = 'TRIGGERED' | 'NOT_TRIGGERED' | 'INSUFFICIENT_DATA'

export interface RecordCommitmentCheckInput {
  readonly commitmentId: string
  readonly sessionDate: string
  readonly status: CommitmentCheckStatus
  readonly reason: string
  readonly ruleKind: ExitRule['kind']
  readonly evaluatedAt: string
}

export interface CommitmentCheck {
  readonly sessionDate: string
  readonly status: CommitmentCheckStatus
  readonly reason: string
  readonly evaluatedAt: string
}

export interface RadarCommitmentEvent {
  readonly id: number
  readonly kind: RadarCommitmentEventKind
  readonly occurredAt: string
  readonly sessionDate: string | null
  readonly thesisState: ThesisState | null
  readonly price: number | null
  readonly note: string | null
}

export interface RadarCommitment {
  readonly id: string
  readonly ticker: string
  readonly protocol: RadarProtocol
  readonly detector: string
  readonly detectorVersion: string
  readonly committedAt: string
  readonly entrySessionDate: string
  readonly entryPrice: number
  readonly thesis: string
  readonly invalidation: string
  readonly exitRule: ExitRule
  readonly reviewIntervalDays: number
  readonly candidateSnapshot: Readonly<Record<string, unknown>>
  readonly events: readonly RadarCommitmentEvent[]
  /**
   * The most recent exit-rule evaluation, or null if the check has never run for this
   * commitment. Null is not the same as "not triggered" and the page must not show it
   * as such — an unguarded holding looks identical to a guarded one otherwise.
   */
  readonly latestCheck: CommitmentCheck | null
  /** Derived from the event trail; there is no stored status column to fall out of sync. */
  readonly status: 'OPEN' | 'CLOSED'
  readonly nextReviewDate: string
  readonly reviewOverdueDays: number
}

const TEXT_LIMIT = 4000

function requireText(value: string, field: string, limit = TEXT_LIMIT): string {
  const trimmed = value?.trim() ?? ''
  if (trimmed.length === 0) throw new Error(`${field} is required`)
  if (trimmed.length > limit) throw new Error(`${field} must be at most ${limit} characters`)
  return trimmed
}

function requireIsoInstant(value: string, field: string): string {
  if (typeof value !== 'string' || !value.endsWith('Z') || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be an ISO instant ending in Z`)
  }
  return value
}

function requireSessionDate(value: string, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error(`${field} must be a YYYY-MM-DD session date`)
  }
  return value
}

/**
 * Freezes one pre-commitment.
 *
 * Validation throws rather than coercing: this is the boundary where the user's own
 * words and numbers enter the ledger, and a silently defaulted stop or an empty
 * invalidation condition would leave a commitment that looks binding but decides
 * nothing. A row that is written here can never be edited again, so it must be right
 * on the way in.
 */
export function recordCommitment(db: DatabaseSync, input: RecordCommitmentInput): void {
  const ticker = requireText(input.ticker, 'ticker', 10).toUpperCase()
  if (!/^[A-Z][A-Z0-9.-]*$/.test(ticker)) throw new Error('ticker must be a plain symbol')
  if (input.protocol !== 'SWING' && input.protocol !== 'LONG') throw new Error('protocol must be SWING or LONG')
  if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0) throw new Error('entryPrice must be positive')
  if (!Number.isInteger(input.reviewIntervalDays) || input.reviewIntervalDays < 1 || input.reviewIntervalDays > 365) {
    throw new Error('reviewIntervalDays must be an integer between 1 and 365')
  }
  const exitRule = parseExitRule(input.exitRule)

  db.prepare(`
    INSERT INTO radar_commitments (
      id, ticker, protocol, detector, detector_version, committed_at, entry_session_date,
      entry_price, thesis, invalidation, exit_rule_kind, exit_rule_json,
      review_interval_days, candidate_snapshot_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    requireText(input.id, 'id', 128), ticker, input.protocol,
    requireText(input.detector, 'detector', 64), requireText(input.detectorVersion, 'detectorVersion', 64),
    requireIsoInstant(input.committedAt, 'committedAt'),
    requireSessionDate(input.entrySessionDate, 'entrySessionDate'), input.entryPrice,
    requireText(input.thesis, 'thesis'), requireText(input.invalidation, 'invalidation'),
    exitRule.kind, JSON.stringify(exitRule), input.reviewIntervalDays,
    JSON.stringify(input.candidateSnapshot ?? {}), new Date().toISOString(),
  )
}

export function appendCommitmentEvent(db: DatabaseSync, input: AppendCommitmentEventInput): void {
  if (input.kind === 'REVIEW' && !input.thesisState) {
    throw new Error('a review must state whether the thesis holds')
  }
  if (input.price !== undefined && (!Number.isFinite(input.price) || input.price <= 0)) {
    throw new Error('price must be positive when provided')
  }
  db.prepare(`
    INSERT INTO radar_commitment_events (
      commitment_id, kind, occurred_at, session_date, thesis_state, price, note, detail_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.commitmentId, input.kind, requireIsoInstant(input.occurredAt, 'occurredAt'),
    input.sessionDate === undefined ? null : requireSessionDate(input.sessionDate, 'sessionDate'),
    input.thesisState ?? null, input.price ?? null,
    input.note === undefined ? null : requireText(input.note, 'note'),
    input.detail === undefined ? null : JSON.stringify(input.detail), new Date().toISOString(),
  )
}

/**
 * Appends one exit-rule evaluation.
 *
 * Every run records a row, including runs that could not evaluate anything: the absence
 * of a row means the check never ran, which is the one state the card must be able to
 * distinguish from a rule that simply has not fired.
 */
export function recordCommitmentCheck(db: DatabaseSync, input: RecordCommitmentCheckInput): void {
  db.prepare(`
    INSERT INTO radar_commitment_checks (
      commitment_id, session_date, status, reason, rule_kind, evaluated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    input.commitmentId, requireSessionDate(input.sessionDate, 'sessionDate'), input.status,
    requireText(input.reason, 'reason', 1000), input.ruleKind,
    requireIsoInstant(input.evaluatedAt, 'evaluatedAt'),
  )
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/** Lists commitments newest first, with status and review timing derived from the event trail. */
export function listCommitments(
  db: DatabaseSync,
  options: { readonly status?: 'OPEN' | 'CLOSED'; readonly asOf?: string } = {},
): readonly RadarCommitment[] {
  const asOf = options.asOf ?? new Date().toISOString().slice(0, 10)
  const rows = db.prepare(`
    SELECT id, ticker, protocol, detector AS detector, detector_version AS detectorVersion,
      committed_at AS committedAt, entry_session_date AS entrySessionDate, entry_price AS entryPrice,
      thesis, invalidation, exit_rule_json AS exitRuleJson,
      review_interval_days AS reviewIntervalDays, candidate_snapshot_json AS candidateSnapshotJson
    FROM radar_commitments ORDER BY committed_at DESC, id DESC
  `).all() as unknown as readonly (Omit<RadarCommitment, 'exitRule' | 'candidateSnapshot' | 'events' | 'status' | 'nextReviewDate' | 'reviewOverdueDays'>
    & { readonly exitRuleJson: string; readonly candidateSnapshotJson: string })[]

  const eventRows = db.prepare(`
    SELECT id, commitment_id AS commitmentId, kind, occurred_at AS occurredAt,
      session_date AS sessionDate, thesis_state AS thesisState, price, note
    FROM radar_commitment_events ORDER BY occurred_at, id
  `).all() as unknown as readonly (RadarCommitmentEvent & { readonly commitmentId: string })[]

  const checkRows = db.prepare(`
    SELECT commitment_id AS commitmentId, session_date AS sessionDate, status, reason,
      evaluated_at AS evaluatedAt
    FROM radar_commitment_checks ORDER BY evaluated_at DESC, id DESC
  `).all() as unknown as readonly (CommitmentCheck & { readonly commitmentId: string })[]
  const latestChecks = new Map<string, CommitmentCheck>()
  for (const { commitmentId, ...check } of checkRows) {
    if (!latestChecks.has(commitmentId)) latestChecks.set(commitmentId, check)
  }

  const byCommitment = new Map<string, RadarCommitmentEvent[]>()
  for (const { commitmentId, ...event } of eventRows) {
    const list = byCommitment.get(commitmentId) ?? []
    list.push(event)
    byCommitment.set(commitmentId, list)
  }

  return rows
    .map((row) => {
      const events = byCommitment.get(row.id) ?? []
      const status = events.some((event) => event.kind === 'CLOSED') ? 'CLOSED' as const : 'OPEN' as const
      const lastReview = [...events].reverse().find((event) => event.kind === 'REVIEW')
      const reviewedFrom = lastReview?.sessionDate ?? lastReview?.occurredAt.slice(0, 10) ?? row.entrySessionDate
      const nextReviewDate = addDays(reviewedFrom, row.reviewIntervalDays)
      const overdue = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${nextReviewDate}T00:00:00Z`)) / 86_400_000)
      return {
        ...row,
        exitRule: parseExitRule(JSON.parse(row.exitRuleJson)),
        candidateSnapshot: JSON.parse(row.candidateSnapshotJson) as Readonly<Record<string, unknown>>,
        events, status, nextReviewDate,
        latestCheck: latestChecks.get(row.id) ?? null,
        reviewOverdueDays: status === 'CLOSED' ? 0 : Math.max(0, overdue),
      }
    })
    .filter((commitment) => options.status === undefined || commitment.status === options.status)
}
