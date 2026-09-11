import { createHash } from 'node:crypto'

import {
  SqliteOpportunityRepository,
  type AppendSourceItemInput,
  type CatalystSourceItem,
  type CreateOpportunityInput,
} from '../db/opportunity-repository.ts'
import {
  evaluateClinicalMateriality,
  extractClinicalFacts,
  type ClinicalPhase,
  type ClinicalFacts,
  type ClinicalResultType,
  type PrimaryEndpointStatus,
  type SafetyStatus,
} from './clinical-template.ts'
import {
  normalizeSecSourceItem,
  type NormalizedSecSourceItem,
  type SecSourceItemInput,
} from './sec-source.ts'

export interface ClinicalReplayItem {
  readonly sourceItem: SecSourceItemInput
  readonly text: string
  readonly ticker?: string | null
  readonly issuer?: string
  readonly exhibitUrl?: string | null
  readonly sourceVerified?: boolean
  readonly contentHash?: string
  /** Stable corpus identifier used in mismatch reports. */
  readonly sampleId?: string
  /** Short annotation kept next to the expected label for auditability. */
  readonly evidenceExcerpt?: string
  /** Human-reviewed expected classification for corpus calibration. */
  readonly expected?: ClinicalReplayExpectation
}

export interface ClinicalReplayExpectation {
  readonly qualified: boolean
  readonly phase?: ClinicalPhase
  readonly resultType?: ClinicalResultType
  readonly primaryEndpoint?: PrimaryEndpointStatus
  readonly safety?: SafetyStatus
}

export interface ClinicalReplayManifest {
  readonly version: 1
  readonly checkpoint: string
  readonly items: readonly ClinicalReplayItem[]
}

export interface ClinicalReplayOptions {
  readonly now?: string | Date
  readonly runId?: string
}

export type ClinicalReplayStatus = 'COMPLETED' | 'FAILED' | 'ALREADY_COMPLETED' | 'ALREADY_ACTIVE'

export interface ClinicalReplaySummary {
  readonly status: ClinicalReplayStatus
  readonly runId: string
  readonly checkpoint: string
  readonly itemsSeen: number
  readonly itemsFetched: number
  readonly itemsFailed: number
  readonly qualified: number
  readonly disqualified: number
  readonly opportunitiesCreated: number
  readonly duplicateSourceItems: number
  readonly duplicateEvents: number
  readonly expectationsReviewed: number
  readonly expectationMismatches: readonly string[]
  readonly errors: readonly string[]
}

const MAX_ITEMS = 1_000
const MAX_ERROR_LENGTH = 500
const MAX_TEXT_LENGTH = 2 * 1024 * 1024
const MAX_SAMPLE_ID_LENGTH = 200
const MAX_EVIDENCE_EXCERPT_LENGTH = 5_000
const HASH_PATTERN = /^[0-9a-f]{64}$/
const TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/
const SEC_ARCHIVE_PATH = /^\/Archives\/edgar\/data\/\d{1,10}\/\d{18}\/[^/]+$/i

/** Parse an untrusted JSON value at the CLI/API boundary before replaying it. */
export function parseClinicalReplayManifest(value: unknown): ClinicalReplayManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('manifest must be an object')
  const candidate = value as Record<string, unknown>
  if (candidate.version !== 1) throw new Error('manifest version must be 1')
  validateBounded(candidate.checkpoint, 'checkpoint', 500)
  if (!Array.isArray(candidate.items) || candidate.items.length > MAX_ITEMS) {
    throw new Error('manifest items must contain at most 1000 entries')
  }
  const items = candidate.items.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`manifest item[${index}] must be an object`)
    const record = item as Record<string, unknown>
    if (!record.sourceItem || typeof record.sourceItem !== 'object' || Array.isArray(record.sourceItem)) {
      throw new Error(`manifest item[${index}].sourceItem must be an object`)
    }
    if (typeof record.text !== 'string') throw new Error(`manifest item[${index}].text must be a string`)
    validateText(record.text)
    validateOptionalReplayAnnotation(record, index)
    const expected = record.expected && typeof record.expected === 'object' && !Array.isArray(record.expected)
      ? Object.freeze({ ...(record.expected as Record<string, unknown>) })
      : record.expected
    return Object.freeze({
      ...record,
      sourceItem: Object.freeze({ ...(record.sourceItem as Record<string, unknown>) }),
      expected,
    }) as unknown as ClinicalReplayItem
  })
  return Object.freeze({ version: 1, checkpoint: candidate.checkpoint, items: Object.freeze(items) })
}

/**
 * Replay a bounded, local manifest through the same source normalization,
 * deterministic facts rule, and append-only repository used by the worker.
 * A run with any item failure is marked FAILED, so its checkpoint cannot move
 * past an unprocessed filing. Successful rows remain durable and are safely
 * reused by the retry.
 */
export function replayClinicalManifest(
  repository: SqliteOpportunityRepository,
  manifest: ClinicalReplayManifest,
  options: ClinicalReplayOptions = {},
): ClinicalReplaySummary {
  validateManifest(manifest)
  const assessedAt = normalizeTimestamp(options.now ?? new Date(), 'now')
  const runId = options.runId ?? deterministicRunId(manifest.checkpoint)
  validateIdentifier(runId, 'runId', 128)

  const started = repository.startIngestionRun({
    id: runId,
    source: 'SEC',
    checkpoint: manifest.checkpoint,
    startedAt: assessedAt,
  })
  if (started.state !== 'ACTIVE') {
    return freezeSummary({
      status: started.state === 'ALREADY_COMPLETED' ? 'ALREADY_COMPLETED' : 'ALREADY_ACTIVE',
      runId: started.run.id,
      checkpoint: manifest.checkpoint,
      itemsSeen: started.run.itemsSeen,
      itemsFetched: started.run.itemsFetched,
      itemsFailed: started.run.itemsFailed,
      qualified: 0,
      disqualified: 0,
      opportunitiesCreated: 0,
      duplicateSourceItems: 0,
      duplicateEvents: 0,
      expectationsReviewed: 0,
      expectationMismatches: [],
      errors: started.run.errorSummary ? [started.run.errorSummary] : [],
    })
  }

  let itemsFetched = 0
  let itemsFailed = 0
  let qualified = 0
  let disqualified = 0
  let opportunitiesCreated = 0
  let duplicateSourceItems = 0
  let duplicateEvents = 0
  let expectationsReviewed = 0
  const expectationMismatches: string[] = []
  const errors: string[] = []

  for (const [index, rawItem] of manifest.items.entries()) {
    try {
      const result = replayItem(repository, rawItem, assessedAt)
      itemsFetched += 1
      if (result.qualified) qualified += 1
      else disqualified += 1
      if (result.opportunityInserted) opportunitiesCreated += 1
      if (result.sourceInserted) {
        // no-op; this branch makes the source dedupe decision explicit below
      } else {
        duplicateSourceItems += 1
      }
      if (!result.eventInserted) duplicateEvents += 1
      if (rawItem.expected) {
        expectationsReviewed += 1
        expectationMismatches.push(...result.expectationMismatches)
      }
    } catch (error) {
      itemsFailed += 1
      const message = boundedError(error)
      errors.push(`item[${index}]: ${message}`)
      // A normalized item with unusable text is still retained as a failed
      // source item when possible; it remains visible in the audit ledger.
      tryAppendFailedSource(repository, rawItem, assessedAt, message)
    }
  }

  if (itemsFailed > 0) {
    const summary = errors.join('; ').slice(0, MAX_ERROR_LENGTH) || 'replay item failed'
    repository.failIngestionRun(runId, assessedAt, summary)
    return freezeSummary({
      status: 'FAILED', runId, checkpoint: manifest.checkpoint,
      itemsSeen: manifest.items.length, itemsFetched, itemsFailed, qualified,
      disqualified, opportunitiesCreated, duplicateSourceItems, duplicateEvents,
      expectationsReviewed, expectationMismatches, errors,
    })
  }

  repository.completeIngestionRun({
    id: runId,
    completedAt: assessedAt,
    checkpointAfter: manifest.checkpoint,
    itemsSeen: manifest.items.length,
    itemsFetched,
    itemsFailed,
  })
  return freezeSummary({
    status: 'COMPLETED', runId, checkpoint: manifest.checkpoint,
    itemsSeen: manifest.items.length, itemsFetched, itemsFailed, qualified,
    disqualified, opportunitiesCreated, duplicateSourceItems, duplicateEvents,
    expectationsReviewed, expectationMismatches, errors,
  })
}

interface ReplayItemResult {
  readonly qualified: boolean
  readonly sourceInserted: boolean
  readonly eventInserted: boolean
  readonly opportunityInserted: boolean
  readonly expectationMismatches: readonly string[]
}

function replayItem(
  repository: SqliteOpportunityRepository,
  item: ClinicalReplayItem,
  assessedAt: string,
): ReplayItemResult {
  const normalized = normalizeSecSourceItem(item.sourceItem)
  const text = validateText(item.text)
  const ticker = normalizeTicker(item.ticker)
  const sourceVerified = item.sourceVerified !== false
  const contentHash = normalizeContentHash(item.contentHash) ?? sha256(text)
  const sourceInput = createSourceInput(normalized, item, ticker, contentHash, assessedAt)
  const source = repository.appendSourceItem(sourceInput)
  const persistedSource = source.item.fetchStatus === 'FETCHED' && source.item.contentHash === contentHash
    ? source.item
    : repository.markSourceItemFetched({ id: source.item.id, contentHash, fetchedAt: assessedAt })
  const facts = extractClinicalFacts({ sourceUrl: normalized.documentUrl, text })
  const decision = evaluateClinicalMateriality(facts, {
    sourceVerified: sourceVerified && ticker !== null,
    sourceStatus: sourceVerified ? 'VERIFIED' : 'UNVERIFIED',
  })
  const eventId = deterministicEventId(normalized.accessionNumber)
  const event = repository.appendCatalystEvent({
    id: eventId,
    sourceItemId: persistedSource.id,
    eventType: 'CLINICAL_TOPLINE',
    factsJson: JSON.stringify(facts),
    evidenceJson: JSON.stringify(facts.evidenceSpans),
    extractionStatus: eventExtractionStatus(facts, decision.qualified),
    direction: decision.direction,
    materiality: materialityForStorage(decision.materiality),
    ruleVersion: decision.ruleVersion,
    ruleSnapshotJson: JSON.stringify(decision.ruleSnapshot),
    snapshotSha256: decision.snapshotSha256,
    extractedAt: assessedAt,
    createdAt: assessedAt,
  })

  let opportunityInserted = false
  const qualifies = decision.qualified && ticker !== null
  if (qualifies) {
    const opportunity = repository.createOpportunity(createOpportunityInput(
      normalized,
      source.item,
      ticker,
      item.issuer ?? normalized.companyName ?? `CIK ${normalized.cik}`,
      event.event.id,
      assessedAt,
    ))
    opportunityInserted = opportunity.inserted
    repository.appendStateChange({
      id: `state-${event.event.id}`,
      opportunityId: opportunity.opportunity.id,
      transitionKey: `${opportunity.opportunity.id}:QUALIFIED`,
      fromLifecycle: null,
      toLifecycle: 'QUALIFIED',
      fromMarketState: null,
      toMarketState: 'PENDING_DATA',
      fromExtensionState: null,
      toExtensionState: 'UNKNOWN',
      trigger: 'CLINICAL_RULE',
      reason: 'verified clinical topline rule passed; market data not assessed in Slice A',
      marketDataAt: null,
      recordedAt: assessedAt,
      ruleVersion: decision.ruleVersion,
      snapshotJson: JSON.stringify({ facts, decision }),
      snapshotSha256: decision.snapshotSha256,
    })
  }

  return Object.freeze({
    qualified: qualifies,
    sourceInserted: source.inserted,
    eventInserted: event.inserted,
    opportunityInserted,
    expectationMismatches: compareExpectation(
      item.expected,
      facts,
      qualifies,
      item.sampleId ?? normalized.accessionNumber,
    ),
  })
}

function createSourceInput(
  normalized: NormalizedSecSourceItem,
  item: ClinicalReplayItem,
  ticker: string | null,
  contentHash: string,
  assessedAt: string,
): AppendSourceItemInput {
  const exhibitUrl = normalizeExhibitUrl(item.exhibitUrl)
  return Object.freeze({
    source: 'SEC',
    accession: normalized.accessionNumber,
    cik: normalized.cik,
    ticker,
    form: normalized.form,
    acceptedAt: normalized.acceptedAt,
    observedAt: normalized.observedAt,
    filingUrl: normalized.documentUrl,
    exhibitUrl,
    contentHash,
    fetchStatus: 'FETCHED',
    metadataJson: JSON.stringify({
      companyName: normalized.companyName ?? null,
      title: normalized.title ?? null,
      replay: true,
    }),
    createdAt: assessedAt,
  })
}

function createOpportunityInput(
  normalized: NormalizedSecSourceItem,
  source: CatalystSourceItem,
  ticker: string,
  issuer: string,
  eventId: string,
  assessedAt: string,
): CreateOpportunityInput {
  const expiresAt = new Date(Date.parse(assessedAt) + 5 * 24 * 60 * 60 * 1_000).toISOString()
  return Object.freeze({
    id: `opportunity-${normalized.accessionNumber}`,
    eventId,
    ticker,
    issuer: boundedString(issuer, 300, 'issuer'),
    lifecycle: 'QUALIFIED',
    marketState: 'PENDING_DATA',
    extensionState: 'UNKNOWN',
    referencePrice: null,
    referencePriceAt: null,
    openedAt: assessedAt,
    updatedAt: assessedAt,
    expiresAt,
    createdAt: source.createdAt,
  })
}

function eventExtractionStatus(facts: ClinicalFacts, qualified: boolean): 'VERIFIED' | 'INCOMPLETE' | 'DISQUALIFIED' {
  if (qualified) return 'VERIFIED'
  return facts.extractionStatus === 'COMPLETE' ? 'DISQUALIFIED' : 'INCOMPLETE'
}

function materialityForStorage(value: 'MATERIAL' | 'NOT_MATERIAL' | 'UNKNOWN'): 'HIGH' | 'LOW' | 'UNKNOWN' {
  if (value === 'MATERIAL') return 'HIGH'
  if (value === 'NOT_MATERIAL') return 'LOW'
  return 'UNKNOWN'
}

function tryAppendFailedSource(
  repository: SqliteOpportunityRepository,
  item: ClinicalReplayItem,
  assessedAt: string,
  errorMessage: string,
): void {
  try {
    const normalized = normalizeSecSourceItem(item.sourceItem)
    repository.appendSourceItem({
      source: 'SEC',
      accession: normalized.accessionNumber,
      cik: normalized.cik,
      ticker: normalizeTicker(item.ticker),
      form: normalized.form,
      acceptedAt: normalized.acceptedAt,
      observedAt: normalized.observedAt,
      filingUrl: normalized.documentUrl,
      exhibitUrl: normalizeExhibitUrl(item.exhibitUrl),
      contentHash: null,
      fetchStatus: 'FAILED',
      fetchError: errorMessage,
      metadataJson: JSON.stringify({
        companyName: normalized.companyName ?? null,
        title: normalized.title ?? null,
        replay: true,
      }),
      createdAt: assessedAt,
    })
  } catch {
    // A malformed source identity has no safe primary key to retain. The run
    // error remains durable, and the checkpoint still does not advance.
  }
}

function validateManifest(manifest: ClinicalReplayManifest): void {
  if (!manifest || typeof manifest !== 'object' || manifest.version !== 1) throw new Error('manifest version must be 1')
  validateBounded(manifest.checkpoint, 'checkpoint', 500)
  if (!Array.isArray(manifest.items) || manifest.items.length > MAX_ITEMS) throw new Error('manifest items must contain at most 1000 entries')
  manifest.items.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`manifest item[${index}] must be an object`)
    validateOptionalReplayAnnotation(item as unknown as Record<string, unknown>, index)
  })
}

function validateOptionalReplayAnnotation(record: Record<string, unknown>, index: number): void {
  if (record.sampleId !== undefined) validateBounded(record.sampleId, `manifest item[${index}].sampleId`, MAX_SAMPLE_ID_LENGTH)
  if (record.evidenceExcerpt !== undefined) {
    validateBounded(record.evidenceExcerpt, `manifest item[${index}].evidenceExcerpt`, MAX_EVIDENCE_EXCERPT_LENGTH)
    if (typeof record.text === 'string' && !record.text.includes(record.evidenceExcerpt)) {
      throw new Error(`manifest item[${index}].evidenceExcerpt must be contained in text`)
    }
  }
  if (record.expected === undefined) return
  if (!record.expected || typeof record.expected !== 'object' || Array.isArray(record.expected)) {
    throw new Error(`manifest item[${index}].expected must be an object`)
  }
  const expected = record.expected as Record<string, unknown>
  const supportedKeys = new Set(['qualified', 'phase', 'resultType', 'primaryEndpoint', 'safety'])
  for (const key of Object.keys(expected)) {
    if (!supportedKeys.has(key)) throw new Error(`manifest item[${index}].expected.${key} is not supported`)
  }
  if (typeof expected.qualified !== 'boolean') throw new Error(`manifest item[${index}].expected.qualified must be a boolean`)
  validateOptionalEnum(expected.phase, ['PHASE_2B', 'PHASE_3', 'OTHER', 'UNCLEAR'], `manifest item[${index}].expected.phase`)
  validateOptionalEnum(expected.resultType, ['TOPLINE', 'FINAL', 'OTHER', 'UNCLEAR'], `manifest item[${index}].expected.resultType`)
  validateOptionalEnum(expected.primaryEndpoint, ['MET', 'NOT_MET', 'MIXED', 'UNCLEAR'], `manifest item[${index}].expected.primaryEndpoint`)
  validateOptionalEnum(expected.safety, ['NO_EXPLICIT_NEW_SIGNAL', 'EXPLICIT_CONCERN', 'UNCLEAR'], `manifest item[${index}].expected.safety`)
}

function validateOptionalEnum(value: unknown, allowed: readonly string[], name: string): void {
  if (value !== undefined && (typeof value !== 'string' || !allowed.includes(value))) {
    throw new Error(`${name} is invalid`)
  }
}

function compareExpectation(
  expected: ClinicalReplayExpectation | undefined,
  facts: ClinicalFacts,
  qualified: boolean,
  sampleId: string,
): readonly string[] {
  if (!expected) return Object.freeze([])
  const mismatches: string[] = []
  if (expected.qualified !== qualified) mismatches.push(`${sampleId}:qualified`)
  if (expected.phase !== undefined && expected.phase !== facts.phase) mismatches.push(`${sampleId}:phase`)
  if (expected.resultType !== undefined && expected.resultType !== facts.resultType) mismatches.push(`${sampleId}:resultType`)
  if (expected.primaryEndpoint !== undefined && expected.primaryEndpoint !== facts.primaryEndpoint) {
    mismatches.push(`${sampleId}:primaryEndpoint`)
  }
  if (expected.safety !== undefined && expected.safety !== facts.safety) mismatches.push(`${sampleId}:safety`)
  return Object.freeze(mismatches)
}

function validateText(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('text must be non-empty')
  if (new TextEncoder().encode(value).byteLength > MAX_TEXT_LENGTH) throw new Error('text exceeds replay size limit')
  return value
}

function normalizeTicker(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new Error('ticker must be a string or null')
  const ticker = value.trim().toUpperCase()
  if (!TICKER_PATTERN.test(ticker)) throw new Error('ticker must be uppercase')
  return ticker
}

function normalizeContentHash(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !HASH_PATTERN.test(value)) throw new Error('contentHash must be a lowercase SHA-256 hash')
  return value
}

function normalizeExhibitUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new Error('exhibitUrl must be a string or null')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('exhibitUrl must be a valid SEC Archives URL')
  }
  if (url.protocol !== 'https:' || !['sec.gov', 'www.sec.gov'].includes(url.hostname.toLowerCase())
    || url.username !== '' || url.password !== '' || (url.port !== '' && url.port !== '443')
    || !SEC_ARCHIVE_PATH.test(url.pathname)) {
    throw new Error('exhibitUrl must be a valid SEC Archives URL')
  }
  url.search = ''
  url.hash = ''
  if (url.hostname.toLowerCase() === 'sec.gov') url.hostname = 'www.sec.gov'
  return url.toString()
}

function normalizeTimestamp(value: string | Date, name: string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error(`${name} must be a valid timestamp`)
  return date.toISOString()
}

function deterministicRunId(checkpoint: string): string {
  return `replay-${sha256(checkpoint).slice(0, 32)}`
}

function deterministicEventId(accession: string): string {
  return `clinical-${accession}`
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'unknown replay error'
  return message.trim().slice(0, MAX_ERROR_LENGTH) || 'unknown replay error'
}

function boundedString(value: string, maxLength: number, name: string): string {
  validateBounded(value, name, maxLength)
  return value.trim()
}

function validateBounded(value: unknown, name: string, maxLength: number): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`${name} must be 1–${maxLength} characters`)
  }
}

function validateIdentifier(value: unknown, name: string, maxLength: number): asserts value is string {
  validateBounded(value, name, maxLength)
}

function freezeSummary(summary: ClinicalReplaySummary): ClinicalReplaySummary {
  return Object.freeze({
    ...summary,
    errors: Object.freeze([...summary.errors]),
    expectationMismatches: Object.freeze([...summary.expectationMismatches]),
  })
}
