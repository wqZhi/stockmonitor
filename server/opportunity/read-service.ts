import type {
  OpportunityDetailDto,
  OpportunityEvidenceDto,
  OpportunityFactDto,
  OpportunityFeedbackRating,
  OpportunityListDto,
  OpportunityListItemDto,
  OpportunityMarketSnapshotDto,
  OpportunityMarketState,
  OpportunityLifecycle,
  OpportunityEntryState,
  OpportunityStatusDto,
} from '../../src/api/opportunity.ts'
import {
  SqliteOpportunityRepository,
  type AppendOpportunityFeedbackInput,
  type OpportunityReadCursor,
  type OpportunityReadRecord,
  type OpportunityStateChange,
} from '../db/opportunity-repository.ts'

export interface OpportunityListInput {
  readonly lifecycle: OpportunityLifecycle
  readonly marketState?: OpportunityMarketState
  readonly limit: number
  readonly cursor?: string | null
}

export interface OpportunityFeedbackInput extends AppendOpportunityFeedbackInput {
  readonly rating: OpportunityFeedbackRating
}

export class OpportunityRadarService {
  constructor(private readonly repository: SqliteOpportunityRepository) {}

  getStatus(now: string = new Date().toISOString()): OpportunityStatusDto {
    validateTimestamp(now, 'now')
    const status = this.repository.getOpportunityRadarStatus()
    const successAgeMs = status.lastSuccessAt === null ? Number.POSITIVE_INFINITY : Date.parse(now) - Date.parse(status.lastSuccessAt)
    const health = status.latestSecPollStatus === null && status.lastSuccessAt === null
      ? 'NEVER_RUN'
      : status.latestSecPollStatus === 'FAILED' || successAgeMs < 0 || successAgeMs > FIVE_MINUTES_MS
        ? 'DEGRADED'
      : status.activeCount === 0 ? 'EMPTY' : 'READY'
    return Object.freeze({
      mode: 'SHADOW', health, generatedAt: now, activeCount: status.activeCount, closedCount: status.closedCount,
      feedbackCounts: Object.freeze({
        useful: status.feedbackUsefulCount, noisy: status.feedbackNoisyCount,
        misleading: status.feedbackMisleadingCount,
      }),
      outcomeCounts: Object.freeze({ pending: status.outcomePendingCount, resolved: status.outcomeResolvedCount }),
      capabilities: OPPORTUNITY_CAPABILITIES,
      scanScope: Object.freeze({ source: 'SEC', forms: Object.freeze(['8-K', '6-K'] as const), eventType: 'CLINICAL_TOPLINE' }),
      sec: Object.freeze({
        lastAttemptAt: status.latestSecPollAt, lastSuccessAt: status.lastSuccessAt,
        lastFailureAt: status.lastFailureAt,
        error: status.latestSecPollStatus === 'FAILED' ? 'SEC 数据暂不可用' : null,
      }),
      market: Object.freeze({ cadence: 'delayed-15m', marketDataAt: status.marketDataAt }),
      latestSecPollAt: status.latestSecPollAt, latestSecPollStatus: status.latestSecPollStatus,
      delayedCount: status.delayedCount, missingMarketDataCount: status.missingMarketDataCount,
    })
  }

  list(input: OpportunityListInput): OpportunityListDto {
    if (input.lifecycle !== 'ACTIVE' && input.lifecycle !== 'CLOSED') throw new Error('lifecycle must be ACTIVE or CLOSED')
    validateMarketState(input.marketState)
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) throw new Error('limit must be between 1 and 100')
    const before = input.cursor ? decodeCursor(input.cursor) : undefined
    const records = this.repository.listOpportunityReadRecords({
      lifecycle: input.lifecycle, marketState: input.marketState, limit: input.limit + 1, before,
    })
    const visible = records.slice(0, input.limit)
    const last = visible.at(-1)
    return Object.freeze({
      items: Object.freeze(visible.map(toListItem)),
      nextCursor: records.length > input.limit && last
        ? encodeCursor({ updatedAt: last.updatedAt, id: last.id })
        : null,
    })
  }

  getDetail(id: string): OpportunityDetailDto | undefined {
    validatePublicId(id)
    const record = this.repository.findOpportunityReadRecord(id)
    if (!record || (record.lifecycle !== 'ACTIVE' && record.lifecycle !== 'CLOSED')) return undefined
    if (!isOfficialSecUrl(record.filingUrl)
      || (record.exhibitUrl !== null && !isOfficialSecUrl(record.exhibitUrl))) {
      throw new Error('opportunity source is not an official SEC URL')
    }
    const facts = parseFacts(record.factsJson)
    const evidence = parseEvidence(record.evidenceJson)
    const timelineRecords = this.repository.listStateChanges(id)
    const market = parseLatestMarket(timelineRecords)
    const degradedSections = Object.freeze([
      ...(facts.ok ? [] : ['FACTS'] as const),
      ...(evidence.ok ? [] : ['EVIDENCE'] as const),
      ...(market.ok ? [] : ['MARKET'] as const),
    ])
    return Object.freeze({
      ...toListItem(record),
      source: Object.freeze({
        provider: 'SEC', accession: record.accession, form: record.form,
        filingUrl: record.filingUrl, exhibitUrl: record.exhibitUrl, observedAt: record.observedAt,
      }),
      facts: facts.value,
      evidence: evidence.value,
      market: market.value,
      outcomes: Object.freeze(this.repository.listOutcomes(id).map((outcome) => Object.freeze({
        horizon: outcome.horizon, status: outcome.status, resolvedAt: outcome.resolvedAt,
        targetDataAt: outcome.targetDataAt, returnPct: outcome.returnPct,
        spyAdjustedReturnPct: outcome.spyAdjustedReturnPct,
      }))),
      timeline: Object.freeze(timelineRecords.map((change) => Object.freeze({
        id: change.id, trigger: change.trigger, reason: change.reason, lifecycle: change.toLifecycle,
        marketState: change.toMarketState, extensionState: change.toExtensionState,
        marketDataAt: change.marketDataAt, recordedAt: change.recordedAt,
      }))),
      degradedSections,
      qualificationReasons: qualificationReasons(timelineRecords),
      expiryCondition: record.expiresAt ? `Expires at ${record.expiresAt}` : 'No automatic expiry recorded',
      researchBoundary: 'Shadow research only; not investment advice or an execution signal.',
    })
  }

  appendFeedback(input: OpportunityFeedbackInput) {
    validatePublicId(input.opportunityId)
    validateUuid(input.requestId)
    if (!FEEDBACK_RATINGS.includes(input.rating)) throw new Error('invalid feedback rating')
    validateTimestamp(input.createdAt, 'createdAt')
    return this.repository.appendFeedback(input)
  }
}

function toListItem(record: OpportunityReadRecord): OpportunityListItemDto {
  if (record.lifecycle !== 'ACTIVE' && record.lifecycle !== 'CLOSED') throw new Error('read model only exposes public opportunities')
  const facts = parseFacts(record.factsJson).value
  const market = parseMarketSnapshotJson(record.latestMarketSnapshotJson).value
  const freshness = market?.freshness ?? 'MISSING'
  const marketState = freshness === 'CURRENT' ? record.marketState : 'DELAYED'
  const extensionState = freshness === 'CURRENT' ? record.extensionState : 'UNKNOWN'
  return Object.freeze({
    id: record.id, ticker: record.ticker, issuer: record.issuer, lifecycle: record.lifecycle,
    marketState, extensionState, opportunityType: 'CLINICAL_CATALYST',
    entryState: toEntryState(freshness, record.extensionState),
    direction: record.direction, materiality: record.materiality,
    referencePrice: record.referencePrice, referencePriceAt: record.referencePriceAt,
    acceptedAt: record.acceptedAt, observedAt: record.observedAt,
    updatedAt: record.updatedAt, expiresAt: record.expiresAt,
    phase: facts.phase ?? 'UNKNOWN', resultType: facts.resultType ?? 'UNKNOWN',
    primaryEndpoint: facts.primaryEndpoint ?? 'UNKNOWN', safety: facts.safety ?? 'UNKNOWN',
    ruleVersion: record.ruleVersion, currentPrice: market?.currentPrice ?? null,
    marketDataAt: record.latestMarketDataAt ?? market?.currentPriceAt ?? null,
    candidateReturnPct: market?.candidateReturnPct ?? null, spyReturnPct: market?.spyReturnPct ?? null,
    spyAdjustedReturnPct: market?.spyAdjustedReturnPct ?? null, freshness,
    uncertainty: deriveUncertainty(record, freshness),
  })
}

function toEntryState(
  freshness: OpportunityMarketSnapshotDto['freshness'],
  extensionState: OpportunityReadRecord['extensionState'],
): OpportunityEntryState {
  if (freshness !== 'CURRENT') return 'UNKNOWN'
  if (extensionState === 'NOT_EXTENDED') return 'EARLY'
  return extensionState
}

function parseFacts(value: string): Readonly<{ ok: boolean; value: OpportunityFactDto }> {
  const parsed = parseObject(value)
  if (!parsed) return Object.freeze({ ok: false, value: Object.freeze({}) })
  const safe: OpportunityFactDto = Object.freeze({
    ...pickString(parsed, 'phase'), ...pickString(parsed, 'resultType'),
    ...pickString(parsed, 'primaryEndpoint'), ...pickString(parsed, 'safety'),
    ...pickNullableString(parsed, 'productName'), ...pickNullableString(parsed, 'indication'),
    ...pickNullableString(parsed, 'trialId'),
  })
  return Object.freeze({ ok: true, value: safe })
}

function parseEvidence(value: string): Readonly<{ ok: boolean; value: readonly OpportunityEvidenceDto[] }> {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return Object.freeze({ ok: false, value: Object.freeze([]) }) }
  if (!Array.isArray(parsed)) return Object.freeze({ ok: false, value: Object.freeze([]) })
  const evidence = parsed.flatMap((entry): OpportunityEvidenceDto[] => {
    if (!isRecord(entry) || typeof entry.excerpt !== 'string' || entry.excerpt.trim().length === 0) return []
    const sourceUrl = isOfficialSecUrl(entry.sourceUrl) ? entry.sourceUrl : null
    if (!sourceUrl) return []
    return [Object.freeze({
      excerpt: entry.excerpt.slice(0, 1_000), sourceUrl,
      ...(typeof entry.fact === 'string' && entry.fact.trim() ? { fact: entry.fact.slice(0, 100) } : {}),
    })]
  })
  return Object.freeze({ ok: true, value: Object.freeze(evidence) })
}

function parseLatestMarket(changes: readonly OpportunityStateChange[]): Readonly<{
  ok: boolean
  value: OpportunityMarketSnapshotDto | null
}> {
  const latest = findLatestChange(changes, 'MARKET_REACTION')
  if (!latest) return Object.freeze({ ok: true, value: null })
  return parseMarketSnapshotJson(latest.snapshotJson)
}

function parseMarketSnapshotJson(value: string | null): Readonly<{
  ok: boolean
  value: OpportunityMarketSnapshotDto | null
}> {
  if (value === null) return Object.freeze({ ok: true, value: null })
  const snapshot = parseObject(value)
  const assessment = snapshot && isRecord(snapshot.assessment) ? snapshot.assessment : null
  if (!assessment || !isFreshness(assessment.freshness)) return Object.freeze({ ok: false, value: null })
  return Object.freeze({ ok: true, value: Object.freeze({
    freshness: assessment.freshness,
    currentPrice: finiteOrNull(assessment.currentPrice),
    currentPriceAt: timestampOrNull(assessment.currentPriceAt),
    candidateReturnPct: finiteOrNull(assessment.candidateReturnPct),
    spyReturnPct: finiteOrNull(assessment.spyReturnPct),
    spyAdjustedReturnPct: finiteOrNull(assessment.spyAdjustedReturnPct),
  }) })
}

function deriveUncertainty(record: OpportunityReadRecord, freshness: OpportunityMarketSnapshotDto['freshness']): string {
  if (freshness === 'MISSING') return 'MARKET_DATA_MISSING'
  if (freshness === 'DELAYED' || record.marketState === 'DELAYED') return 'MARKET_DATA_DELAYED'
  if (record.marketState === 'PENDING_DATA' || record.marketState === 'UNCONFIRMED') return 'MARKET_REACTION_UNCONFIRMED'
  if (record.extensionState === 'UNKNOWN') return 'EXTENSION_UNKNOWN'
  return 'NONE'
}

function qualificationReasons(changes: readonly OpportunityStateChange[]): readonly string[] {
  const qualification = findLatestChange(changes, 'CLINICAL_RULE')
  if (!qualification) return Object.freeze([])
  const snapshot = parseObject(qualification.snapshotJson)
  const decision = snapshot && isRecord(snapshot.decision) ? snapshot.decision : null
  if (!decision || !Array.isArray(decision.reasons)) return Object.freeze([])
  return Object.freeze(decision.reasons.filter((reason): reason is string => typeof reason === 'string').map((reason) => reason.slice(0, 100)))
}

function findLatestChange(changes: readonly OpportunityStateChange[], trigger: string): OpportunityStateChange | undefined {
  for (let index = changes.length - 1; index >= 0; index -= 1) {
    const change = changes[index]
    if (change?.trigger === trigger) return change
  }
  return undefined
}

function encodeCursor(cursor: OpportunityReadCursor): string {
  return Buffer.from(JSON.stringify({ v: 1, u: cursor.updatedAt, i: cursor.id }), 'utf8').toString('base64url')
}

function decodeCursor(value: string): OpportunityReadCursor {
  if (typeof value !== 'string' || value.length < 4 || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('cursor is invalid')
  }
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown
    if (!isRecord(parsed) || parsed.v !== 1 || typeof parsed.u !== 'string' || typeof parsed.i !== 'string') throw new Error()
    validateTimestamp(parsed.u, 'cursor.updatedAt')
    validatePublicId(parsed.i)
    return Object.freeze({ updatedAt: parsed.u, id: parsed.i })
  } catch {
    throw new Error('cursor is invalid')
  }
}

function validateMarketState(value: string | undefined): void {
  if (value !== undefined && !MARKET_STATES.includes(value as OpportunityMarketState)) throw new Error('marketState is invalid')
}

function validatePublicId(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('opportunityId is invalid')
}

function validateUuid(value: string): void {
  if (!UUID_PATTERN.test(value)) throw new Error('requestId must be a UUID')
}

function validateTimestamp(value: string, field: string): void {
  if (typeof value !== 'string' || !UTC_TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be an ISO-8601 UTC timestamp`)
  }
}

function parseObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown
    return isRecord(parsed) ? parsed : null
  } catch { return null }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickString(value: Record<string, unknown>, key: string): Record<string, string> {
  return typeof value[key] === 'string' ? { [key]: value[key] } as Record<string, string> : {}
}

function pickNullableString(value: Record<string, unknown>, key: string): Record<string, string | null> {
  return value[key] === null || typeof value[key] === 'string' ? { [key]: value[key] } as Record<string, string | null> : {}
}

function isOfficialSecUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'www.sec.gov' && !url.username && !url.password && !url.port
  } catch { return false }
}

function isFreshness(value: unknown): value is OpportunityMarketSnapshotDto['freshness'] {
  return value === 'CURRENT' || value === 'DELAYED' || value === 'MISSING'
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function timestampOrNull(value: unknown): string | null {
  return typeof value === 'string' && UTC_TIMESTAMP_PATTERN.test(value) && !Number.isNaN(Date.parse(value)) ? value : null
}

const MARKET_STATES = Object.freeze(['PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING'] as const)
const FEEDBACK_RATINGS = Object.freeze(['USEFUL', 'NOISY', 'MISLEADING'] as const)
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const FIVE_MINUTES_MS = 5 * 60 * 1_000
const OPPORTUNITY_CAPABILITIES = Object.freeze({
  clinicalCatalyst: true,
  delayedMarketData: true,
  trendOpportunity: false,
  marketFirst: false,
  ir: false,
  fda: false,
  news: false,
  notification: false,
} as const)
