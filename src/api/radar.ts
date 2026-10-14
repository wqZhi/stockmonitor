export type RadarHorizonDto = '5D' | '20D' | '60D' | '120D'

export interface RadarCohortStatsDto {
  readonly count: number
  readonly medianReturnPct: number | null
  readonly medianExcessVsPoolPct: number | null
  readonly hitRateVsPool: number | null
  readonly rightTailCount: number
  readonly worstReturnPct: number | null
  readonly medianMaxReturnPct: number | null
  readonly medianMinReturnPct: number | null
}

export interface RadarHorizonScorecardDto {
  readonly horizon: RadarHorizonDto
  readonly settledRows: number
  readonly settledSessions: number
  /** The honest sample unit: sessions folded by horizon length. */
  readonly independentPeriods: number
  readonly sufficient: boolean
  readonly displayed: RadarCohortStatsDto
  readonly pool: RadarCohortStatsDto
  readonly poolMedianVsSpyPct: number | null
}

export interface RadarDiscoveryScorecardDto {
  readonly ruleVersion: string
  readonly displayedRankLimit: number
  readonly horizons: readonly RadarHorizonScorecardDto[]
  readonly pendingRows: number
  readonly unresolvableRows: number
}

export interface RadarCaptureScorecardDto {
  readonly closed: number
  readonly open: number
  readonly priced: number
  readonly unpriced: number
  readonly medianReturnPct: number | null
  readonly hitRateVsList: number | null
  readonly medianExcessVsListPct: number | null
  readonly bestReturnPct: number | null
  readonly worstReturnPct: number | null
  readonly sufficient: boolean
}

export interface RadarScorecardDto {
  readonly discovery: RadarDiscoveryScorecardDto
  readonly capture: RadarCaptureScorecardDto
  readonly captureHorizon: RadarHorizonDto
  /** Below this many non-overlapping periods no edge claim is made. */
  readonly minimumIndependentPeriods: number
}

export interface RadarCandidateDto {
  readonly symbol: string
  /** Issuer name; null for sessions recorded before it was stored. */
  readonly companyName: string | null
  readonly rank: number
  readonly momentum12_1: number
  readonly return63: number
  readonly annualVolatility: number
  readonly distanceToSma: number
  readonly returnExTopDays: number
  readonly advUsd: number
  readonly closePrice: number
  /** Recorded sessions this symbol has been on the list. */
  readonly sessionsOnList: number
  /** Rank on the previous recorded session; null means it entered today. */
  readonly previousRank: number | null
}

export interface RadarCandidateHistoryPointDto {
  readonly sessionDate: string
  readonly rank: number
  readonly closePrice: number
}

export interface RadarDimensionPercentileDto {
  readonly dimension: string
  readonly label: string
  readonly value: number
  /** 0–100 within the pool that passed the same gates on the same session. */
  readonly percentile: number
}

export interface RadarDailyCloseDto {
  readonly date: string
  readonly close: number
}

export interface RadarCandidateDetailDto {
  readonly candidate: RadarCandidateDto
  /** Every session this symbol has appeared on, oldest first. */
  readonly history: readonly RadarCandidateHistoryPointDto[]
  readonly percentiles: readonly RadarDimensionPercentileDto[]
  readonly poolSize: number
  /** null when market data could not be read — distinct from an absent field. */
  readonly closes: readonly RadarDailyCloseDto[] | null
}

export interface RadarCandidateListDto {
  /** null when the ranking has never run — which is not the same as "no candidates today". */
  readonly snapshot: {
    readonly sessionDate: string
    readonly ruleVersion: string
    readonly rulesHash: string
    readonly universeSize: number
    readonly liquidSize: number
    readonly scoredSize: number
    readonly exclusionCounts: Readonly<Record<string, number>>
    readonly marketDataAt: string
    readonly candidates: readonly RadarCandidateDto[]
  } | null
  /** Recorded sessions so far; the forward sample that eventually retires UNVALIDATED. */
  readonly forwardSessions: number
  /** Hidden from this reader's list; still ranked and still in the forward sample. */
  readonly ignoredSymbols: readonly string[]
  /** Null until the outcome ledger has anything settled at all. */
  readonly scorecard: RadarScorecardDto | null
  readonly researchBoundary: string
}

export type RadarProtocolDto = 'SWING' | 'LONG'
/** Four-valued: 「强化」is what the old three-valued reading could not express. */
export type RadarThesisDirectionDto = 'STRENGTHENED' | 'UNCHANGED' | 'WEAKENED' | 'BROKEN'
export type RadarEventKindDto = 'REVIEW' | 'EXIT_RULE_TRIGGERED' | 'CLOSED'

export type RadarExitRuleDto =
  | { readonly kind: 'HARD_STOP_PCT'; readonly dropPct: number }
  | { readonly kind: 'TRAILING_HIGH_PCT'; readonly dropPct: number }
  | { readonly kind: 'BELOW_SMA'; readonly sessions: number; readonly consecutive: number }
  | { readonly kind: 'NONE' }

export interface RadarCommitmentEventDto {
  readonly id: number
  readonly kind: RadarEventKindDto
  readonly occurredAt: string
  readonly sessionDate: string | null
  readonly thesisDirection: RadarThesisDirectionDto | null
  readonly price: number | null
  readonly note: string | null
}

export type RadarCheckStatusDto = 'TRIGGERED' | 'NOT_TRIGGERED' | 'INSUFFICIENT_DATA'

export interface RadarCommitmentCheckDto {
  readonly sessionDate: string
  readonly status: RadarCheckStatusDto
  readonly reason: string
  readonly evaluatedAt: string
}

export interface RadarCommitmentAddDto {
  readonly id: number
  readonly sessionDate: string
  readonly price: number
  readonly reason: string
  readonly occurredAt: string
}

export interface RadarCommitmentDto {
  readonly id: string
  readonly ticker: string
  readonly protocol: RadarProtocolDto
  readonly detector: string
  readonly detectorVersion: string
  readonly committedAt: string
  readonly entrySessionDate: string
  readonly entryPrice: number
  readonly thesis: string
  readonly invalidation: string
  readonly exitRule: RadarExitRuleDto
  readonly reviewIntervalDays: number
  readonly candidateSnapshot: Readonly<Record<string, unknown>>
  readonly events: readonly RadarCommitmentEventDto[]
  /** Add-to-position decisions. No amounts — sizing belongs to personalization. */
  readonly adds: readonly RadarCommitmentAddDto[]
  /** null means the daily check has never run for this commitment — not that it passed. */
  readonly latestCheck: RadarCommitmentCheckDto | null
  readonly status: 'OPEN' | 'CLOSED'
  readonly nextReviewDate: string
  readonly reviewOverdueDays: number
}

export interface RadarCommitmentListDto {
  readonly commitments: readonly RadarCommitmentDto[]
  /** Present so the page can state what the ledger does and does not claim. */
  readonly researchBoundary: string
}

export interface CreateRadarCommitmentRequest {
  readonly requestId: string
  readonly ticker: string
  readonly protocol: RadarProtocolDto
  readonly entrySessionDate: string
  readonly entryPrice: number
  readonly thesis: string
  readonly invalidation: string
  readonly exitRule: RadarExitRuleDto
  readonly reviewIntervalDays: number
  readonly candidateSnapshot?: Readonly<Record<string, unknown>>
}

/** `EXIT_RULE_TRIGGERED` is intentionally absent: only the daily check may record one. */
export interface AppendRadarEventRequest {
  readonly kind: 'REVIEW' | 'CLOSED'
  readonly thesisDirection?: RadarThesisDirectionDto
  readonly note?: string
  readonly price?: number
  readonly sessionDate?: string
}

type ApiSuccess<T> = { readonly success: true; readonly data: T }
type ApiFailure = { readonly success: false; readonly error?: { readonly code?: string; readonly message?: string; readonly field?: string } }

export class RadarRequestError extends Error {
  readonly status: number | undefined
  readonly code: string
  readonly field: string | undefined

  constructor(message: string, options: { status?: number; code?: string; field?: string } = {}) {
    super(message)
    this.name = 'RadarRequestError'
    this.status = options.status
    this.code = options.code ?? 'RADAR_REQUEST_FAILED'
    this.field = options.field
  }
}

async function requestJson<T>(url: string, init: RequestInit, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, headers: { Accept: 'application/json', ...init.headers } })
  } catch (error) {
    throw new RadarRequestError(error instanceof Error ? error.message : '无法连接机会雷达服务')
  }
  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new RadarRequestError(`机会雷达返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new RadarRequestError(`机会雷达返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new RadarRequestError(failure?.message ?? `机会雷达响应异常（HTTP ${response.status}）`, {
      status: response.status, code: failure?.code, field: failure?.field,
    })
  }
  return payload.data
}

export interface RecordRadarAddRequest {
  readonly sessionDate: string
  readonly price: number
  readonly reason: string
}

export function recordRadarCommitmentAdd(
  commitmentId: string,
  input: RecordRadarAddRequest,
  fetcher: typeof fetch = fetch,
) {
  validateCommitmentId(commitmentId)
  return requestJson<RadarCommitmentDto>(
    `/api/radar/commitments/${encodeURIComponent(commitmentId)}/adds`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
    fetcher,
  )
}

export function requestRadarCandidates(fetcher: typeof fetch = fetch) {
  return requestJson<RadarCandidateListDto>('/api/radar/candidates', {}, fetcher)
}

export function ignoreRadarSymbol(symbol: string, fetcher: typeof fetch = fetch) {
  return requestJson<{ readonly ignoredSymbols: readonly string[] }>(
    `/api/radar/candidates/ignored/${encodeURIComponent(symbol)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    fetcher,
  )
}

export function unignoreRadarSymbol(symbol: string, fetcher: typeof fetch = fetch) {
  return requestJson<{ readonly ignoredSymbols: readonly string[] }>(
    `/api/radar/candidates/ignored/${encodeURIComponent(symbol)}`,
    { method: 'DELETE' },
    fetcher,
  )
}

export function requestRadarCandidateDetail(symbol: string, fetcher: typeof fetch = fetch) {
  return requestJson<RadarCandidateDetailDto>(
    `/api/radar/candidates/detail/${encodeURIComponent(symbol)}`, {}, fetcher,
  )
}

export function requestRadarCommitments(
  params: { readonly status?: 'OPEN' | 'CLOSED' } = {},
  fetcher: typeof fetch = fetch,
) {
  const query = params.status ? `?status=${params.status}` : ''
  return requestJson<RadarCommitmentListDto>(`/api/radar/commitments${query}`, {}, fetcher)
}

export function createRadarCommitment(input: CreateRadarCommitmentRequest, fetcher: typeof fetch = fetch) {
  return requestJson<RadarCommitmentDto>('/api/radar/commitments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }, fetcher)
}

export function appendRadarCommitmentEvent(
  commitmentId: string,
  input: AppendRadarEventRequest,
  fetcher: typeof fetch = fetch,
) {
  validateCommitmentId(commitmentId)
  return requestJson<RadarCommitmentDto>(
    `/api/radar/commitments/${encodeURIComponent(commitmentId)}/events`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
    fetcher,
  )
}

function validateCommitmentId(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('commitmentId 格式无效')
}
