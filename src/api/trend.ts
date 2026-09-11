export type TrendLifecycle = 'ACTIVE' | 'CLOSED'
export type TrendPhase = 'FORMING' | 'CONFIRMED' | 'EXTENDED' | 'FADED'
export type TrendEvidenceGrade = 'A' | 'B' | 'C' | 'D'
export type TrendEvidenceDimension = 'STRUCTURE' | 'RELATIVE_STRENGTH' | 'VOLUME' | 'BREADTH'
export type TrendFreshness = 'CURRENT' | 'STALE' | 'MISSING'

export interface TrendCoverageDto {
  readonly observedSessions: number
  readonly requiredSessions: number
  readonly observedPeers: number
  readonly requiredPeers: number
}

export interface TrendStatusDto {
  readonly mode: 'SHADOW'
  readonly health: 'READY' | 'DEGRADED' | 'EMPTY' | 'NEVER_RUN'
  readonly enabled: boolean
  readonly generatedAt: string
  readonly lastSuccessfulSession: string | null
  readonly activeCount: number
  readonly closedCount: number
  readonly universe: { readonly symbols: number; readonly benchmarks: readonly ('SPY' | 'SMH')[] }
  readonly researchBoundary: string
}

export interface TrendListItemDto {
  readonly id: string
  readonly ticker: string
  readonly issuer: string
  readonly lifecycle: TrendLifecycle
  readonly opportunityType: 'PRICE_TREND'
  readonly phase: TrendPhase
  readonly evidence: readonly TrendEvidenceDto[]
  readonly asOfSession: string
  readonly updatedAt: string
  readonly ruleVersion: string
  readonly spyRelativeStrengthPct: number | null
  readonly smhRelativeStrengthPct: number | null
  readonly volumeRatio: number | null
  readonly peerBreadthPct: number | null
  readonly coverage: TrendCoverageDto
  readonly freshness: TrendFreshness
  readonly uncertainty: string
}

export interface TrendEvidenceDto {
  readonly grade: TrendEvidenceGrade
  readonly dimension: TrendEvidenceDimension
  readonly passed: boolean
  readonly explanation: string
  readonly metrics: Readonly<Record<string, number>>
}

export interface TrendTimelineItemDto {
  readonly phase: TrendPhase
  readonly asOfSession: string
  readonly recordedAt: string
  readonly reason: string
}

export interface TrendDetailDto extends TrendListItemDto {
  readonly researchBoundary: string
  readonly qualificationReasons: readonly string[]
  readonly timeline: readonly TrendTimelineItemDto[]
  readonly expiryCondition: string
}

export interface TrendListDto {
  readonly items: readonly TrendListItemDto[]
  readonly nextCursor: string | null
}

export interface TrendListParams {
  readonly lifecycle?: TrendLifecycle
  readonly limit?: number
  readonly cursor?: string
}

interface ApiFailure {
  readonly success: false
  readonly error: { readonly code: string; readonly message: string; readonly field?: string }
}
interface ApiSuccess<T> { readonly success: true; readonly data: T }

export class TrendRequestError extends Error {
  readonly status?: number
  readonly code: string
  readonly field?: string

  constructor(message: string, options: { status?: number; code?: string; field?: string } = {}) {
    super(message)
    this.name = 'TrendRequestError'
    this.status = options.status
    this.code = options.code ?? 'TREND_REQUEST_FAILED'
    this.field = options.field
  }
}

async function requestJson<T>(url: string, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(url, { headers: { Accept: 'application/json' } })
  } catch (error) {
    throw new TrendRequestError(error instanceof Error ? error.message : '无法连接趋势机会服务')
  }
  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new TrendRequestError(`趋势机会返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new TrendRequestError(`趋势机会返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new TrendRequestError(failure?.message ?? `趋势机会响应异常（HTTP ${response.status}）`, {
      status: response.status, code: failure?.code, field: failure?.field,
    })
  }
  return payload.data
}

export function requestTrendStatus(fetcher: typeof fetch = fetch) {
  return requestJson<TrendStatusDto>('/api/trends/status', fetcher)
}

export function requestTrendList(params: TrendListParams = {}, fetcher: typeof fetch = fetch) {
  const query = new URLSearchParams([
    ['lifecycle', params.lifecycle ?? 'ACTIVE'],
    ['limit', String(params.limit ?? 20)],
    ...(params.cursor ? [['cursor', params.cursor]] : []),
  ])
  return requestJson<TrendListDto>(`/api/trends?${query.toString()}`, fetcher)
}

export function requestTrendDetail(trendId: string, fetcher: typeof fetch = fetch) {
  validateTrendId(trendId)
  return requestJson<TrendDetailDto>(`/api/trends/${encodeURIComponent(trendId)}`, fetcher)
}

function validateTrendId(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('trendId 格式无效')
}
