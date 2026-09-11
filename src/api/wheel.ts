import { normalizeMarketSymbol } from '../types'

export type WheelStrategy = 'CASH_SECURED_PUT' | 'COVERED_CALL'
export type WheelLegStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'EXPIRED' | 'ASSIGNED' | 'CALLED_AWAY' | 'CANCELLED'
export type WheelCycleStatus = 'CASH' | 'PUT_OPEN' | 'SHARES_HELD' | 'CALL_OPEN' | 'CLOSED'
export type WheelLegEvent = 'CLOSED' | 'EXPIRED' | 'ASSIGNED' | 'CALLED_AWAY' | 'CANCELLED'
export type WheelEventCheck = 'CLEAR' | 'PENDING' | 'PRESENT' | 'NOT_APPLICABLE'

export interface WheelLegInput {
  readonly strategy: WheelStrategy
  readonly symbol: string
  readonly contracts: number
  readonly underlyingPriceCents: number
  readonly strikePriceCents: number
  readonly optionPriceCents: number
  readonly bidCents: number
  readonly askCents: number
  readonly limitPriceCents: number
  readonly feesCents: number
  readonly dte: number
  readonly deltaBps: number
  readonly ivBps: number
  readonly ivPercentileBps: number
  readonly marketDataAt?: string
  readonly eventCheck: WheelEventCheck
  readonly coverageConfirmed: boolean
  readonly assignmentPlanConfirmed: boolean
  readonly standardContractConfirmed: boolean
  readonly sharesHeld?: number
  readonly shareCostCents?: number
}

export interface WheelCycle {
  readonly id: string
  readonly symbol: string
  readonly status: WheelCycleStatus | string
  readonly createdAt: string
  readonly closedAt?: string
  readonly notes?: string
}

export interface WheelLeg {
  readonly id: string
  readonly cycleId: string
  readonly strategy: WheelStrategy | string
  readonly symbol: string
  readonly status: WheelLegStatus | string
  readonly strikePriceCents: number
  readonly optionPriceCents: number
  readonly contracts: number
  readonly openedAt: string
  readonly closedAt?: string
  readonly profitTargetPriceCents?: number
  readonly realizedNetPnlCents?: number
  readonly feesCents?: number
  readonly note?: string
}

export interface WheelSettings {
  readonly dteMin?: number
  readonly dteMax?: number
  readonly deltaMinBps?: number
  readonly deltaMaxBps?: number
  readonly ivMinBps?: number
  readonly ivMaxBps?: number
  readonly profitTargetBps?: number
  readonly ruleVersion?: string
}

export interface WheelWorkspaceData {
  readonly cycles: readonly WheelCycle[]
  readonly legs: readonly WheelLeg[]
  readonly settings?: WheelSettings
}

export interface CreateWheelCycleRequest {
  readonly requestId: string
  readonly symbol: string
  readonly strategy: WheelStrategy
  readonly notes?: string
}

export interface CreateWheelLegRequest {
  readonly requestId: string
  readonly input: WheelLegInput
}

export interface CreateWheelPositionRequest {
  readonly cycle: CreateWheelCycleRequest
  readonly leg: CreateWheelLegRequest
}

export interface WheelPosition {
  readonly cycle: WheelCycle
  readonly leg: WheelLeg
}

export interface RecordWheelLegEventRequest {
  readonly requestId: string
  readonly event: WheelLegEvent
  readonly underlyingPriceCents?: number
  readonly optionPriceCents?: number
  readonly feesCents?: number
  readonly note?: string
}

export type WheelObservationSource = 'MANUAL' | 'ALPACA_INDICATIVE'
export type WheelObservationDisciplineStatus = 'ON_PLAN' | 'DEVIATED' | 'REVIEW_NEEDED'

export interface RecordWheelLegObservationRequest {
  readonly requestId: string
  readonly marketDataAt: string
  readonly underlyingPriceCents: number
  readonly optionMarkPriceCents?: number
  readonly dteRemaining?: number
  readonly estimatedCloseFeesCents?: number
  readonly underlyingSource?: WheelObservationSource
  readonly disciplineStatus?: WheelObservationDisciplineStatus
  readonly note?: string
}

export interface WheelObservationMetrics {
  readonly optionUnrealizedPnlCents: number | null
  readonly stockUnrealizedPnlCents: number | null
  readonly combinedUnrealizedPnlCents: number | null
  readonly targetProgressBps: number | null
  readonly profitTargetReached: boolean | null
  readonly strikeDistanceBps: number | null
}

export interface WheelObservationFlag {
  readonly code: string
  readonly severity: 'INFO' | 'REVIEW' | 'UNKNOWN'
  readonly label: string
  readonly detail: string
}

export interface WheelLegObservation {
  readonly id: string
  readonly legId: string
  readonly ruleVersion: string
  readonly snapshotSha256: string
  readonly observedAt: string
  readonly marketDataAt: string
  readonly underlyingPriceCents: number
  readonly optionMarkPriceCents?: number
  readonly dteRemaining?: number
  readonly estimatedCloseFeesCents?: number
  readonly underlyingSource: WheelObservationSource
  readonly disciplineStatus?: WheelObservationDisciplineStatus
  readonly note?: string
  readonly metrics: WheelObservationMetrics
  readonly flags: readonly WheelObservationFlag[]
}

export interface WheelLegObservationsPage {
  readonly observations: readonly WheelLegObservation[]
  readonly nextBefore?: string
}

export interface SaveWheelSettingsRequest extends WheelSettings {
  readonly requestId: string
}

interface ApiFailure {
  readonly success: false
  readonly error?: { readonly code?: string; readonly message?: string; readonly field?: string }
}

interface ApiSuccess<T> { readonly success: true; readonly data: T }

export class WheelRequestError extends Error {
  readonly status?: number
  readonly code: string
  readonly field?: string

  constructor(message: string, options: { status?: number; code?: string; field?: string } = {}) {
    super(message)
    this.name = 'WheelRequestError'
    this.status = options.status
    this.code = options.code ?? 'WHEEL_REQUEST_FAILED'
    this.field = options.field
  }
}

async function requestJson<T>(url: string, init: RequestInit, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    const requestUrl = typeof window === 'undefined' ? new URL(url, 'http://localhost').toString() : url
    response = await fetcher(requestUrl, {
      ...init,
      headers: { Accept: 'application/json', ...init.headers },
    })
  } catch (error) {
    throw new WheelRequestError(error instanceof Error ? error.message : '无法连接 Wheel 本地服务')
  }

  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new WheelRequestError(`Wheel 服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new WheelRequestError(`Wheel 服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new WheelRequestError(failure?.message ?? `Wheel 服务响应异常（HTTP ${response.status}）`, {
      status: response.status,
      code: failure?.code,
      field: failure?.field,
    })
  }
  if (!('data' in payload)) throw new WheelRequestError(`Wheel 服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  return payload.data
}

const jsonHeaders = { 'Content-Type': 'application/json' }

export function requestWheelWorkspace(value: string, limit = 20, fetcher: typeof fetch = fetch): Promise<WheelWorkspaceData> {
  const symbol = normalizeMarketSymbol(value)
  const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)))
  return requestJson<WheelWorkspaceData>(`/api/wheel/workspace?symbol=${encodeURIComponent(symbol)}&limit=${boundedLimit}`, {}, fetcher)
}

export function saveWheelSettings(request: SaveWheelSettingsRequest, fetcher: typeof fetch = fetch) {
  return requestJson<WheelSettings>('/api/wheel/settings', {
    method: 'PUT', headers: jsonHeaders, body: JSON.stringify(request),
  }, fetcher)
}

export function createWheelCycle(request: CreateWheelCycleRequest, fetcher: typeof fetch = fetch) {
  return requestJson<WheelCycle>('/api/wheel/cycles', {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({ ...request, symbol: normalizeMarketSymbol(request.symbol) }),
  }, fetcher)
}

export function createWheelLeg(cycleId: string, request: CreateWheelLegRequest, fetcher: typeof fetch = fetch) {
  const input = { ...request.input, symbol: normalizeMarketSymbol(request.input.symbol) }
  return requestJson<WheelLeg>(`/api/wheel/cycles/${encodeURIComponent(cycleId)}/legs`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ ...request, input }),
  }, fetcher)
}

export function createWheelPosition(request: CreateWheelPositionRequest, fetcher: typeof fetch = fetch) {
  const cycle = { ...request.cycle, symbol: normalizeMarketSymbol(request.cycle.symbol) }
  const leg = { ...request.leg, input: { ...request.leg.input, symbol: normalizeMarketSymbol(request.leg.input.symbol) } }
  return requestJson<WheelPosition>('/api/wheel/positions', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ cycle, leg }),
  }, fetcher)
}

export function recordWheelLegEvent(legId: string, request: RecordWheelLegEventRequest, fetcher: typeof fetch = fetch) {
  return requestJson<WheelLeg>(`/api/wheel/legs/${encodeURIComponent(legId)}/events`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(request),
  }, fetcher)
}

export function requestWheelLegObservations(legId: string, limit = 7, fetcher: typeof fetch = fetch) {
  const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)))
  return requestJson<WheelLegObservationsPage>(`/api/wheel/legs/${encodeURIComponent(legId)}/observations?limit=${boundedLimit}`, {}, fetcher)
}

export async function appendWheelLegObservation(legId: string, request: RecordWheelLegObservationRequest, fetcher: typeof fetch = fetch) {
  const result = await requestJson<WheelLegObservation | { readonly observation: WheelLegObservation }>(`/api/wheel/legs/${encodeURIComponent(legId)}/observations`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(request),
  }, fetcher)
  return 'observation' in result ? result.observation : result
}
