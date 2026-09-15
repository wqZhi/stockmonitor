import { createHash } from 'node:crypto'

import { normalizeMarketSymbol } from '../../src/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import type { AppendCommitmentEventInput, RecordCommitmentInput } from '../db/radar-commitment-repository.ts'
import { parseExitRule } from './exit-rules.ts'

/**
 * Parses commitment requests arriving from the browser.
 *
 * Two properties of the ledger make this boundary stricter than a normal form handler.
 *
 * Rows are immutable, so a double-submitted form would leave two frozen commitments
 * that nothing can remove. `requestId` therefore derives the primary key: a retry
 * lands on the same row and is rejected by the key rather than duplicated.
 *
 * And `EXIT_RULE_TRIGGERED` is refused here. That event asserts the system evaluated
 * a stored rule against real prices; only the worker that actually performs the check
 * may record one. Accepting it over HTTP would let the audit trail claim a check that
 * never ran.
 *
 * The entry date must be a real NYSE session for the same reason immutability demands
 * care: the daily check locates the entry bar by that date, so a weekend or holiday
 * makes the exit rule permanently unevaluable — a frozen commitment that nothing can
 * ever guard and nothing can edit. Caught here rather than surfaced as a daily failure.
 */
export class CommitmentRequestError extends Error {
  constructor(readonly field: string, message: string) {
    super(message)
    this.name = 'CommitmentRequestError'
  }
}

const CREATE_KEYS = [
  'requestId', 'ticker', 'protocol', 'entrySessionDate', 'entryPrice',
  'thesis', 'invalidation', 'exitRule', 'reviewIntervalDays', 'candidateSnapshot',
] as const
const EVENT_KEYS = ['kind', 'thesisDirection', 'note', 'price', 'sessionDate'] as const
const ADD_KEYS = ['sessionDate', 'price', 'reason'] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireExactKeys(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw new CommitmentRequestError(label, `${label} 必须是 JSON 对象`)
  const unknownKey = Object.keys(value).find((key) => !allowed.includes(key))
  if (unknownKey) throw new CommitmentRequestError(unknownKey, `不认识的字段 ${unknownKey}`)
  return value
}

function requireString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw new CommitmentRequestError(field, `${field} 必须是字符串`)
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new CommitmentRequestError(field, `${field} 不能为空`)
  if (trimmed.length > max) throw new CommitmentRequestError(field, `${field} 不能超过 ${max} 字`)
  return trimmed
}

function requireSessionDate(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new CommitmentRequestError(field, `${field} 必须是 YYYY-MM-DD 交易日`)
  }
  return value
}

export interface ParseCommitmentOptions {
  readonly detector: string
  readonly detectorVersion: string
  readonly committedAt: string
  /** Session dates after this are rejected: a commitment cannot be entered in the future. */
  readonly latestSessionDate: string
}

export function parseCreateCommitment(body: unknown, options: ParseCommitmentOptions): RecordCommitmentInput {
  const raw = requireExactKeys(body, CREATE_KEYS, 'body')

  const requestId = requireString(raw.requestId, 'requestId', 128)
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) {
    throw new CommitmentRequestError('requestId', 'requestId 必须是 8–128 位的 [A-Za-z0-9_-]')
  }

  let ticker: string
  try { ticker = normalizeMarketSymbol(requireString(raw.ticker, 'ticker', 10)) }
  catch { throw new CommitmentRequestError('ticker', '市场代码格式无效') }

  if (raw.protocol !== 'SWING' && raw.protocol !== 'LONG') {
    throw new CommitmentRequestError('protocol', 'protocol 只能是 SWING 或 LONG')
  }

  const entrySessionDate = requireSessionDate(raw.entrySessionDate, 'entrySessionDate')
  if (entrySessionDate > options.latestSessionDate) {
    throw new CommitmentRequestError('entrySessionDate', '进场日不能晚于最近交易日')
  }
  if (!isNyseTradingDay(entrySessionDate)) {
    throw new CommitmentRequestError('entrySessionDate',
      `${entrySessionDate} 不是 NYSE 交易日；出场检查要靠这一天的日线定位进场价，`
      + '选非交易日会让这条承诺永远无法被检查，而承诺冻结后改不了')
  }

  if (typeof raw.entryPrice !== 'number' || !Number.isFinite(raw.entryPrice) || raw.entryPrice <= 0) {
    throw new CommitmentRequestError('entryPrice', 'entryPrice 必须是正数')
  }
  const reviewIntervalDays = raw.reviewIntervalDays
  if (typeof reviewIntervalDays !== 'number' || !Number.isInteger(reviewIntervalDays)
    || reviewIntervalDays < 1 || reviewIntervalDays > 365) {
    throw new CommitmentRequestError('reviewIntervalDays', 'reviewIntervalDays 必须是 1–365 的整数')
  }

  let exitRule
  try { exitRule = parseExitRule(raw.exitRule) }
  catch (error) { throw new CommitmentRequestError('exitRule', error instanceof Error ? error.message : '出场规则无效') }

  const candidateSnapshot = raw.candidateSnapshot === undefined
    ? {}
    : requireExactKeysOpen(raw.candidateSnapshot)

  return Object.freeze({
    // Derived from requestId so a retried submit collides on the primary key instead of
    // appending a second immutable commitment.
    id: `commit-${ticker}-${entrySessionDate}-${createHash('sha256').update(requestId).digest('hex').slice(0, 12)}`,
    ticker,
    protocol: raw.protocol,
    detector: options.detector,
    detectorVersion: options.detectorVersion,
    committedAt: options.committedAt,
    entrySessionDate,
    entryPrice: raw.entryPrice,
    thesis: requireString(raw.thesis, 'thesis', 4000),
    invalidation: requireString(raw.invalidation, 'invalidation', 4000),
    exitRule,
    reviewIntervalDays,
    candidateSnapshot,
  })
}

/** The snapshot is opaque evidence, so keys are not constrained — but it must be a flat JSON object. */
function requireExactKeysOpen(value: unknown): Readonly<Record<string, unknown>> {
  if (!isPlainObject(value)) throw new CommitmentRequestError('candidateSnapshot', 'candidateSnapshot 必须是 JSON 对象')
  const serialized = JSON.stringify(value)
  if (serialized.length > 8000) throw new CommitmentRequestError('candidateSnapshot', 'candidateSnapshot 过大')
  return Object.freeze({ ...value })
}

/**
 * Parses an add-to-position decision.
 *
 * `reason` is required and free text. An add without a stated reason is the failure the
 * ledger exists to prevent — the whole value of recording it is being able to read, months
 * later, what made you think the thesis had strengthened.
 *
 * No amount is accepted; `positionSize` and its relatives are rejected as unknown fields.
 */
export function parseCommitmentAdd(
  body: unknown,
  context: { readonly commitmentId: string; readonly occurredAt: string; readonly latestSessionDate: string },
): import('../db/radar-commitment-repository.ts').RecordCommitmentAddInput {
  const raw = requireExactKeys(body, ADD_KEYS, 'body')
  const sessionDate = requireSessionDate(raw.sessionDate, 'sessionDate')
  if (sessionDate > context.latestSessionDate) {
    throw new CommitmentRequestError('sessionDate', '加仓日不能晚于最近交易日')
  }
  if (!isNyseTradingDay(sessionDate)) {
    throw new CommitmentRequestError('sessionDate', `${sessionDate} 不是 NYSE 交易日`)
  }
  if (typeof raw.price !== 'number' || !Number.isFinite(raw.price) || raw.price <= 0) {
    throw new CommitmentRequestError('price', 'price 必须是正数')
  }
  return Object.freeze({
    commitmentId: context.commitmentId,
    sessionDate,
    price: raw.price,
    reason: requireString(raw.reason, 'reason', 4000),
    occurredAt: context.occurredAt,
  })
}

export function parseAppendEvent(
  body: unknown,
  context: { readonly commitmentId: string; readonly occurredAt: string; readonly latestSessionDate: string },
): AppendCommitmentEventInput {
  const raw = requireExactKeys(body, EVENT_KEYS, 'body')

  if (raw.kind === 'EXIT_RULE_TRIGGERED') {
    throw new CommitmentRequestError('kind',
      'EXIT_RULE_TRIGGERED 只能由每日检查写入——界面不能声称系统做过一次它没做的检查')
  }
  if (raw.kind !== 'REVIEW' && raw.kind !== 'CLOSED') {
    throw new CommitmentRequestError('kind', 'kind 只能是 REVIEW 或 CLOSED')
  }
  const DIRECTIONS = ['STRENGTHENED', 'UNCHANGED', 'WEAKENED', 'BROKEN'] as const
  if (raw.kind === 'REVIEW' && !DIRECTIONS.includes(raw.thesisDirection as typeof DIRECTIONS[number])) {
    throw new CommitmentRequestError('thesisDirection',
      `复核必须说明论点方向：${DIRECTIONS.join(' / ')}`)
  }
  if (raw.kind === 'CLOSED' && raw.thesisDirection !== undefined) {
    throw new CommitmentRequestError('thesisDirection', '平仓事件不带论点方向')
  }
  if (raw.price !== undefined && (typeof raw.price !== 'number' || !Number.isFinite(raw.price) || raw.price <= 0)) {
    throw new CommitmentRequestError('price', 'price 必须是正数')
  }
  const sessionDate = raw.sessionDate === undefined ? undefined : requireSessionDate(raw.sessionDate, 'sessionDate')
  if (sessionDate !== undefined && sessionDate > context.latestSessionDate) {
    throw new CommitmentRequestError('sessionDate', '事件日期不能晚于最近交易日')
  }

  return Object.freeze({
    commitmentId: context.commitmentId,
    kind: raw.kind,
    occurredAt: context.occurredAt,
    ...(sessionDate === undefined ? {} : { sessionDate }),
    ...(raw.kind === 'REVIEW' ? { thesisDirection: raw.thesisDirection as typeof DIRECTIONS[number] } : {}),
    ...(raw.price === undefined ? {} : { price: raw.price as number }),
    ...(raw.note === undefined ? {} : { note: requireString(raw.note, 'note', 4000) }),
  })
}
