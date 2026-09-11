import type {
  TrendCoverageDto,
  TrendDetailDto,
  TrendEvidenceDimension,
  TrendEvidenceDto,
  TrendEvidenceGrade,
  TrendFreshness,
  TrendLifecycle,
  TrendListDto,
  TrendListItemDto,
  TrendPhase,
  TrendStatusDto,
} from '../../src/api/trend.ts'
import type {
  SqliteTrendRepository,
  TrendEpisode,
  TrendObservation,
  TrendRun,
  TrendStateChange,
} from '../db/trend-repository.ts'
import { PRICE_TREND_RULES, TREND_UNIVERSE_V1 } from './rules.ts'

const RESEARCH_BOUNDARY = '仅基于价格、成交量和相对强度；不包含行业供需、库存或盈利预期。'
const DIMENSIONS = ['STRUCTURE', 'RELATIVE_STRENGTH', 'VOLUME', 'BREADTH'] as const
const GRADES: Readonly<Record<TrendEvidenceDimension, TrendEvidenceGrade>> = Object.freeze({
  STRUCTURE: 'A', RELATIVE_STRENGTH: 'B', VOLUME: 'C', BREADTH: 'D',
})
const DIMENSION_LABELS: Readonly<Record<TrendEvidenceDimension, string>> = Object.freeze({
  STRUCTURE: '结构', RELATIVE_STRENGTH: '相对强度', VOLUME: '成交量', BREADTH: '同业广度',
})

export type TrendReadRepository = Pick<SqliteTrendRepository,
  'listRuns' | 'listObservations' | 'findEpisode' | 'findOpenEpisode' | 'listStateChanges' | 'listOutcomes'>

export interface TrendListInput {
  readonly lifecycle: TrendLifecycle
  readonly limit: number
  readonly cursor?: string | null
}

export class TrendReadError extends Error {
  constructor(readonly code: 'INVALID_CURSOR' | 'INVALID_INPUT', message: string) {
    super(message)
    this.name = 'TrendReadError'
  }
}

export class TrendReadService {
  constructor(private readonly repository: TrendReadRepository) {}

  getStatus(now: string = new Date().toISOString()): TrendStatusDto {
    validateTimestamp(now)
    const runs = this.repository.listRuns(100)
    const latest = runs[0]
    const latestSuccessful = runs.find((run) => run.status === 'COMPLETED')
    const episodes = this.collectEpisodes()
    const activeCount = episodes.filter((item) => lifecycleOf(item) === 'ACTIVE').length
    const closedCount = episodes.length - activeCount
    const health = latestSuccessful === undefined ? (latest?.status === 'FAILED' ? 'DEGRADED' : 'NEVER_RUN')
      : latest?.status === 'FAILED' ? 'DEGRADED'
        : activeCount === 0 ? 'EMPTY' : 'READY'
    return deepFreeze({
      mode: 'SHADOW', health, enabled: true, generatedAt: now,
      lastSuccessfulSession: latestSuccessful?.sessionDate ?? null,
      activeCount, closedCount,
      universe: { symbols: TREND_UNIVERSE_V1.candidates.length, benchmarks: TREND_UNIVERSE_V1.benchmarks },
      researchBoundary: RESEARCH_BOUNDARY,
    })
  }

  list(input: TrendListInput): TrendListDto {
    validateListInput(input)
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined
    const latestSuccessfulSession = this.repository.listRuns(100).find((run) => run.status === 'COMPLETED')?.sessionDate ?? null
    const rows = this.collectEpisodes()
      .filter((episode) => lifecycleOf(episode) === input.lifecycle)
      .map((episode) => this.toListItem(episode, latestSuccessfulSession))
      .filter((item): item is TrendListItemDto => item !== undefined)
      .sort(compareItems)
      .filter((item) => !cursor || item.updatedAt < cursor.updatedAt
        || (item.updatedAt === cursor.updatedAt && item.id < cursor.id))
    const visible = rows.slice(0, input.limit)
    const last = visible.at(-1)
    return deepFreeze({
      items: visible,
      nextCursor: rows.length > input.limit && last
        ? encodeCursor({ updatedAt: last.updatedAt, id: last.id }) : null,
    })
  }

  getDetail(id: string): TrendDetailDto | undefined {
    validateId(id)
    const episode = this.repository.findEpisode(id)
    if (!episode) return undefined
    const latestSuccessfulSession = this.repository.listRuns(100).find((run) => run.status === 'COMPLETED')?.sessionDate ?? null
    const item = this.toListItem(episode, latestSuccessfulSession)
    if (!item) return undefined
    const changes = this.repository.listStateChanges(id)
    const observations = this.repository.listObservations({
      symbol: episode.symbol, ruleVersion: episode.ruleVersion, limit: 1_000,
    })
    const observationsById = new Map(observations.map((observation) => [observation.id, observation]))
    const timeline = changes.map((change) => toTimeline(change, observationsById.get(change.observationId)?.sessionDate
      ?? item.asOfSession))
    return deepFreeze({
      ...item,
      researchBoundary: RESEARCH_BOUNDARY,
      qualificationReasons: item.evidence.filter((evidence) => evidence.passed).map((evidence) => evidence.explanation),
      timeline,
      expiryCondition: '任一核心趋势证据失效时进入 FADED；仅以收盘后已完成交易日重新评估。',
    })
  }

  private collectEpisodes(): readonly TrendEpisode[] {
    const observations = this.repository.listObservations({ limit: 10_000 })
    const episodes = new Map<string, TrendEpisode>()
    const cohorts = new Set(observations.map((item) => `${item.symbol}\u0000${item.ruleVersion}`))
    for (const cohort of cohorts) {
      const [symbol, ruleVersion] = cohort.split('\u0000') as [string, string]
      const open = this.repository.findOpenEpisode(symbol, ruleVersion)
      if (open) episodes.set(open.id, open)
    }
    for (const outcome of this.repository.listOutcomes()) {
      if (episodes.has(outcome.episodeId)) continue
      const episode = this.repository.findEpisode(outcome.episodeId)
      if (episode) episodes.set(episode.id, episode)
    }
    return Object.freeze([...episodes.values()])
  }

  private toListItem(episode: TrendEpisode, latestSuccessfulSession: string | null): TrendListItemDto | undefined {
    const observations = this.repository.listObservations({
      symbol: episode.symbol, ruleVersion: episode.ruleVersion, limit: 1_000,
    })
    const relevant = observations.filter((observation) => observation.sessionDate >= episode.openedSessionDate
      && (episode.closedAt === null || observation.observedAt <= episode.closedAt))
    const observation = relevant[0]
    if (!observation) return undefined
    const parsed = parseEvidence(observation.evidenceJson)
    const evidence = parsed.evidence
    const byDimension = new Map(evidence.map((item) => [item.dimension, item]))
    const relative = byDimension.get('RELATIVE_STRENGTH')
    const volume = byDimension.get('VOLUME')
    const breadth = byDimension.get('BREADTH')
    const observedPeers = metric(breadth, 'eligiblePeers') ?? 0
    const coverage: TrendCoverageDto = Object.freeze({
      observedSessions: parsed.alignedSessions,
      requiredSessions: PRICE_TREND_RULES.minimumAlignedSessions,
      observedPeers,
      requiredPeers: PRICE_TREND_RULES.breadth.minimumPeers,
    })
    const freshness: TrendFreshness = !parsed.valid ? 'MISSING'
      : latestSuccessfulSession === observation.sessionDate ? 'CURRENT' : 'STALE'
    const failed = evidence.filter((item) => !item.passed).map((item) => DIMENSION_LABELS[item.dimension])
    return deepFreeze({
      id: episode.id, ticker: episode.symbol, issuer: episode.symbol,
      lifecycle: lifecycleOf(episode), opportunityType: 'PRICE_TREND', phase: publicPhase(episode.state),
      evidence, asOfSession: observation.sessionDate, updatedAt: episode.updatedAt,
      ruleVersion: episode.ruleVersion,
      spyRelativeStrengthPct: metric(relative, 'excessMarket20dPct'),
      smhRelativeStrengthPct: metric(relative, 'excessIndustry20dPct'),
      volumeRatio: metric(volume, 'relativeVolume20d'),
      peerBreadthPct: percentage(metric(breadth, 'passingShare')),
      coverage, freshness,
      uncertainty: parsed.valid
        ? `${failed.length > 0 ? `${failed.join('、')}证据尚未通过；` : ''}${RESEARCH_BOUNDARY}`
        : `A–D 证据暂不可用；${RESEARCH_BOUNDARY}`,
    })
  }
}

function parseEvidence(raw: string): Readonly<{
  valid: boolean; alignedSessions: number; evidence: readonly TrendEvidenceDto[]
}> {
  try {
    const value = JSON.parse(raw) as unknown
    if (!isObject(value) || !Number.isSafeInteger(value.alignedSessions) || Number(value.alignedSessions) < 0
      || !Array.isArray(value.evidence) || value.evidence.length !== DIMENSIONS.length) return missingEvidence()
    const candidates = value.evidence.map((item) => parseEvidenceItem(item)).filter((item): item is TrendEvidenceDto => item !== undefined)
    if (candidates.length !== DIMENSIONS.length
      || new Set(candidates.map((item) => item.dimension)).size !== DIMENSIONS.length) return missingEvidence()
    const byDimension = new Map(candidates.map((item) => [item.dimension, item]))
    return deepFreeze({
      valid: true,
      alignedSessions: Number(value.alignedSessions),
      evidence: DIMENSIONS.map((dimension) => byDimension.get(dimension)!),
    })
  } catch {
    return missingEvidence()
  }
}

function parseEvidenceItem(value: unknown): TrendEvidenceDto | undefined {
  if (!isObject(value) || !DIMENSIONS.includes(value.dimension as TrendEvidenceDimension)
    || typeof value.passed !== 'boolean' || typeof value.explanation !== 'string'
    || value.explanation.length < 1 || value.explanation.length > 300 || !isObject(value.metrics)) return undefined
  const metrics: Record<string, number> = {}
  const entries = Object.entries(value.metrics)
  if (entries.length > 20) return undefined
  for (const [key, item] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(key) || typeof item !== 'number' || !Number.isFinite(item)) return undefined
    metrics[key] = item
  }
  const dimension = value.dimension as TrendEvidenceDimension
  return deepFreeze({ grade: GRADES[dimension], dimension, passed: value.passed,
    explanation: value.explanation, metrics })
}

function missingEvidence() {
  return deepFreeze({
    valid: false, alignedSessions: 0,
    evidence: DIMENSIONS.map((dimension) => ({
      grade: GRADES[dimension], dimension, passed: false,
      explanation: `${GRADES[dimension]}：证据暂不可用`, metrics: {},
    })),
  })
}

function lifecycleOf(episode: TrendEpisode): TrendLifecycle {
  return episode.state === 'FADED' || episode.state === 'INVALIDATED' ? 'CLOSED' : 'ACTIVE'
}

function publicPhase(state: TrendEpisode['state']): TrendPhase {
  return state === 'INVALIDATED' ? 'FADED' : state
}

function toTimeline(change: TrendStateChange, asOfSession: string) {
  return deepFreeze({ phase: publicPhase(change.toState), asOfSession, recordedAt: change.recordedAt, reason: change.reason })
}

function metric(evidence: TrendEvidenceDto | undefined, name: string): number | null {
  const value = evidence?.metrics[name]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function percentage(value: number | null): number | null {
  return value === null ? null : value * 100
}

function compareItems(left: TrendListItemDto, right: TrendListItemDto): number {
  return right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id)
}

interface Cursor { readonly updatedAt: string; readonly id: string }

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

function decodeCursor(raw: string): Cursor {
  try {
    if (!/^[A-Za-z0-9_-]{4,512}$/.test(raw)) throw new Error('invalid')
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown
    if (!isObject(parsed) || Object.keys(parsed).sort().join(',') !== 'id,updatedAt'
      || typeof parsed.updatedAt !== 'string' || typeof parsed.id !== 'string') throw new Error('invalid')
    validateTimestamp(parsed.updatedAt)
    validateId(parsed.id)
    if (encodeCursor({ updatedAt: parsed.updatedAt, id: parsed.id }) !== raw) throw new Error('invalid')
    return Object.freeze({ updatedAt: parsed.updatedAt, id: parsed.id })
  } catch {
    throw new TrendReadError('INVALID_CURSOR', 'cursor 无效')
  }
}

function validateListInput(input: TrendListInput): void {
  if (input.lifecycle !== 'ACTIVE' && input.lifecycle !== 'CLOSED') throw new TrendReadError('INVALID_INPUT', 'lifecycle 无效')
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) throw new TrendReadError('INVALID_INPUT', 'limit 无效')
}

function validateId(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new TrendReadError('INVALID_INPUT', '趋势 ID 无效')
}

function validateTimestamp(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TrendReadError('INVALID_INPUT', '时间格式无效')
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}
