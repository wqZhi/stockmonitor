export type OpportunityLifecycle = 'ACTIVE' | 'CLOSED'
export type OpportunityMarketState = 'PENDING_DATA' | 'DELAYED' | 'UNCONFIRMED' | 'CONFIRMING' | 'CONFIRMED' | 'DIVERGING'
export type OpportunityExtensionState = 'UNKNOWN' | 'NOT_EXTENDED' | 'MOVING' | 'EXTENDED' | 'FADED'
export type OpportunityFeedbackRating = 'USEFUL' | 'NOISY' | 'MISLEADING'
export type OpportunityEntryState = 'UNKNOWN' | 'EARLY' | 'MOVING' | 'EXTENDED' | 'FADED'

export interface OpportunityStatusDto {
  readonly mode: 'SHADOW'
  readonly health: 'READY' | 'DEGRADED' | 'EMPTY' | 'NEVER_RUN'
  readonly generatedAt: string
  readonly activeCount: number
  readonly closedCount: number
  readonly feedbackCounts: { readonly useful: number; readonly noisy: number; readonly misleading: number }
  readonly outcomeCounts: { readonly pending: number; readonly resolved: number }
  readonly capabilities: {
    readonly clinicalCatalyst: true
    readonly delayedMarketData: true
    readonly trendOpportunity: false
    readonly marketFirst: false
    readonly ir: false
    readonly fda: false
    readonly news: false
    readonly notification: false
  }
  readonly scanScope: { readonly source: 'SEC'; readonly forms: readonly ('8-K' | '6-K')[]; readonly eventType: 'CLINICAL_TOPLINE' }
  readonly sec: {
    readonly lastAttemptAt: string | null
    readonly lastSuccessAt: string | null
    readonly lastFailureAt: string | null
    readonly error: string | null
  }
  readonly market: { readonly cadence: 'delayed-15m'; readonly marketDataAt: string | null }
  readonly latestSecPollAt: string | null
  readonly latestSecPollStatus: 'RUNNING' | 'COMPLETED' | 'FAILED' | null
  readonly delayedCount: number
  readonly missingMarketDataCount: number
}

export interface OpportunityListItemDto {
  readonly id: string
  readonly ticker: string
  readonly issuer: string
  readonly lifecycle: OpportunityLifecycle
  readonly marketState: OpportunityMarketState
  readonly extensionState: OpportunityExtensionState
  readonly opportunityType: 'CLINICAL_CATALYST'
  readonly entryState: OpportunityEntryState
  readonly direction: 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN'
  readonly materiality: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN'
  readonly referencePrice: number | null
  readonly referencePriceAt: string | null
  readonly acceptedAt: string
  readonly observedAt: string
  readonly updatedAt: string
  readonly expiresAt: string | null
  readonly phase: string
  readonly resultType: string
  readonly primaryEndpoint: string
  readonly safety: string
  readonly ruleVersion: string
  readonly currentPrice: number | null
  readonly marketDataAt: string | null
  readonly candidateReturnPct: number | null
  readonly spyReturnPct: number | null
  readonly spyAdjustedReturnPct: number | null
  readonly freshness: 'CURRENT' | 'DELAYED' | 'MISSING'
  readonly uncertainty: string
}

export interface OpportunityListDto {
  readonly items: readonly OpportunityListItemDto[]
  readonly nextCursor: string | null
}

export interface OpportunityFactDto {
  readonly phase?: string
  readonly resultType?: string
  readonly primaryEndpoint?: string
  readonly safety?: string
  readonly productName?: string | null
  readonly indication?: string | null
  readonly trialId?: string | null
}

export interface OpportunityEvidenceDto {
  readonly fact?: string
  readonly excerpt: string
  readonly sourceUrl: string
}

export interface OpportunityMarketSnapshotDto {
  readonly freshness: 'CURRENT' | 'DELAYED' | 'MISSING'
  readonly currentPrice: number | null
  readonly currentPriceAt: string | null
  readonly candidateReturnPct: number | null
  readonly spyReturnPct: number | null
  readonly spyAdjustedReturnPct: number | null
}

export interface OpportunityOutcomeDto {
  readonly horizon: '1H' | 'CLOSE' | '1D' | '5D'
  readonly status: 'PENDING' | 'RESOLVED'
  readonly resolvedAt: string | null
  readonly targetDataAt: string | null
  readonly returnPct: number | null
  readonly spyAdjustedReturnPct: number | null
}

export interface OpportunityTimelineItemDto {
  readonly id: string
  readonly trigger: string
  readonly reason: string
  readonly lifecycle: string
  readonly marketState: OpportunityMarketState
  readonly extensionState: OpportunityExtensionState
  readonly marketDataAt: string | null
  readonly recordedAt: string
}

export interface OpportunityDetailDto extends OpportunityListItemDto {
  readonly source: {
    readonly provider: 'SEC'
    readonly accession: string
    readonly form: '8-K' | '6-K'
    readonly filingUrl: string
    readonly exhibitUrl: string | null
    readonly observedAt: string
  }
  readonly facts: OpportunityFactDto
  readonly evidence: readonly OpportunityEvidenceDto[]
  readonly market: OpportunityMarketSnapshotDto | null
  readonly outcomes: readonly OpportunityOutcomeDto[]
  readonly timeline: readonly OpportunityTimelineItemDto[]
  readonly degradedSections: readonly ('FACTS' | 'EVIDENCE' | 'MARKET')[]
  readonly qualificationReasons: readonly string[]
  readonly expiryCondition: string
  readonly researchBoundary: string
}

export interface OpportunityListParams {
  readonly lifecycle?: OpportunityLifecycle
  readonly marketState?: OpportunityMarketState
  readonly limit?: number
  readonly cursor?: string
}

export interface OpportunityFeedbackRequest {
  readonly requestId: string
  readonly opportunityId: string
  readonly rating: OpportunityFeedbackRating
}

interface ApiFailure {
  readonly success: false
  readonly error: { readonly code: string; readonly message: string; readonly field?: string }
}
interface ApiSuccess<T> { readonly success: true; readonly data: T }

export class OpportunityRequestError extends Error {
  readonly status?: number
  readonly code: string
  readonly field?: string

  constructor(message: string, options: { status?: number; code?: string; field?: string } = {}) {
    super(message)
    this.name = 'OpportunityRequestError'
    this.status = options.status
    this.code = options.code ?? 'OPPORTUNITY_REQUEST_FAILED'
    this.field = options.field
  }
}

async function requestJson<T>(url: string, init: RequestInit, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, headers: { Accept: 'application/json', ...init.headers } })
  } catch (error) {
    throw new OpportunityRequestError(error instanceof Error ? error.message : '无法连接机会雷达服务')
  }
  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new OpportunityRequestError(`机会雷达返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new OpportunityRequestError(`机会雷达返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new OpportunityRequestError(failure?.message ?? `机会雷达响应异常（HTTP ${response.status}）`, {
      status: response.status, code: failure?.code, field: failure?.field,
    })
  }
  return payload.data
}

export function requestOpportunityStatus(fetcher: typeof fetch = fetch) {
  return requestJson<OpportunityStatusDto>('/api/opportunities/status', {}, fetcher)
}

export function requestOpportunityList(params: OpportunityListParams = {}, fetcher: typeof fetch = fetch) {
  const query = new URLSearchParams([
    ['lifecycle', params.lifecycle ?? 'ACTIVE'],
    ...(params.marketState ? [['marketState', params.marketState]] : []),
    ['limit', String(params.limit ?? 20)],
    ...(params.cursor ? [['cursor', params.cursor]] : []),
  ])
  return requestJson<OpportunityListDto>(`/api/opportunities?${query.toString()}`, {}, fetcher)
}

export function requestOpportunityDetail(opportunityId: string, fetcher: typeof fetch = fetch) {
  validateOpportunityId(opportunityId)
  return requestJson<OpportunityDetailDto>(`/api/opportunities/${encodeURIComponent(opportunityId)}`, {}, fetcher)
}

export function submitOpportunityFeedback(input: OpportunityFeedbackRequest, fetcher: typeof fetch = fetch) {
  validateOpportunityId(input.opportunityId)
  return requestJson<{ readonly requestId: string; readonly inserted: boolean }>(
    `/api/opportunities/${encodeURIComponent(input.opportunityId)}/feedback`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: input.requestId, rating: input.rating }) },
    fetcher,
  )
}

function validateOpportunityId(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('opportunityId 格式无效')
}
