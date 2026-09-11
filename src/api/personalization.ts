import { normalizeMarketSymbol, type MarketSymbol } from '../types'
import type { RuleValidationStatus } from './watchlist'

export type InvestmentMethod = 'DCA' | 'LONG_TERM_ADD'
export type RiskTolerance = 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE'

export interface PersonalizationInput {
  readonly investmentMethod: InvestmentMethod
  readonly baseContributionCents: number
  readonly portfolioValueCents: number
  readonly currentPositionBps: number
  readonly targetPositionBps: number
  readonly cashLimitCents: number
  readonly riskTolerance: RiskTolerance
  readonly maxSingleContributionBps: number | null
}

export interface PaperTranche {
  readonly label?: string
  readonly percentBps: number
  readonly amountCents: number
  readonly condition: string
}

export interface PaperDecision {
  readonly id: string
  readonly requestId: string
  readonly symbol: MarketSymbol
  readonly status: 'RECOMMENDED' | 'BLOCKED'
  readonly action: 'SKIP' | 'REDUCED' | 'BASE' | 'ENHANCED'
  readonly multiplierBps: 0 | 5_000 | 7_500 | 10_000 | 12_500
  readonly recommendedAmountCents: number
  readonly projectedPositionBps: number
  readonly reasons: readonly string[]
  readonly constraints: readonly string[]
  readonly tranchePlan: readonly PaperTranche[]
  readonly stale: boolean
  readonly market: {
    readonly source: 'OFFICIAL_DASHBOARD'
    readonly generatedAt: string
    readonly marketDataAt?: string
    readonly dataQualityStatus?: string
    readonly direction: string
    readonly stage: string
    readonly ruleValidationStatus: RuleValidationStatus
    readonly ruleVersion: string
  }
  readonly snapshotSha256: string
  readonly generatedAt: string
}

export interface PersonalizationData {
  readonly symbol?: MarketSymbol
  readonly eligibility?: {
    readonly eligible: boolean
    readonly code: 'ELIGIBLE' | 'UNSUPPORTED_SYMBOL' | 'CAPABILITY_NOT_FULL'
    readonly capabilityCoverage: string
    readonly ruleValidationStatus: RuleValidationStatus
    readonly reasons: readonly string[]
  }
  readonly profile: null | Pick<PersonalizationInput, 'investmentMethod' | 'baseContributionCents' | 'portfolioValueCents' | 'cashLimitCents' | 'riskTolerance' | 'maxSingleContributionBps'>
  readonly assetPreference?: null | {
    readonly symbol: MarketSymbol
    readonly currentPositionBps: number
    readonly targetPositionBps: number
  }
  readonly latestDecision?: null | PaperDecision
  readonly decision?: PaperDecision
}

export interface GeneratePaperDecisionRequest {
  readonly requestId: string
  readonly symbol: string
  readonly input: PersonalizationInput
}

interface ApiFailure {
  readonly success: false
  readonly error: { readonly code: string; readonly message: string; readonly field?: string }
}

interface ApiSuccess<T> { readonly success: true; readonly data: T }

export class PersonalizationRequestError extends Error {
  readonly status?: number
  readonly code: string
  readonly field?: string

  constructor(message: string, options: { status?: number; code?: string; field?: string } = {}) {
    super(message)
    this.name = 'PersonalizationRequestError'
    this.status = options.status
    this.code = options.code ?? 'PERSONALIZATION_REQUEST_FAILED'
    this.field = options.field
  }
}

function parseUnsignedDecimal(value: string, label: string): { whole: string; fraction: string } {
  const normalized = value.trim()
  if (!normalized) throw new Error(`${label}不能为空`)
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) throw new Error(`${label}必须是有效金额或百分比`)
  const [whole = '0', fraction = ''] = normalized.split('.')
  if (fraction.length > 2) throw new Error(`${label}最多两位小数`)
  return { whole, fraction: fraction.padEnd(2, '0') }
}

function decimalToHundredths(value: string, label: string): number {
  const { whole, fraction } = parseUnsignedDecimal(value, label)
  const parsed = (BigInt(whole) * 100n) + BigInt(fraction)
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label}超出安全范围`)
  return Number(parsed)
}

export function parseDollarsToCents(value: string, label: string): number {
  return decimalToHundredths(value, label)
}

export function parsePercentToBps(value: string, label: string): number {
  const bps = decimalToHundredths(value, label)
  if (bps > 10_000) throw new Error(`${label}必须在 0 到 100 之间`)
  return bps
}

export function parseOptionalPercentToBps(value: string, label: string): number | null {
  return value.trim() ? parsePercentToBps(value, label) : null
}

async function requestJson<T>(url: string, init: RequestInit, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, headers: { Accept: 'application/json', ...init.headers } })
  } catch (error) {
    throw new PersonalizationRequestError(error instanceof Error ? error.message : '无法连接个性化决策服务')
  }

  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new PersonalizationRequestError(`个性化决策服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new PersonalizationRequestError(`个性化决策服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new PersonalizationRequestError(failure?.message ?? `个性化决策服务响应异常（HTTP ${response.status}）`, {
      status: response.status, code: failure?.code, field: failure?.field,
    })
  }
  return payload.data
}

export function requestPersonalization(value: string, fetcher: typeof fetch = fetch): Promise<PersonalizationData> {
  const symbol = normalizeMarketSymbol(value)
  return requestJson(`/api/personalization/default?symbol=${encodeURIComponent(symbol)}`, {}, fetcher)
}

export function saveAndGeneratePaperDecision(request: GeneratePaperDecisionRequest, fetcher: typeof fetch = fetch): Promise<PersonalizationData> {
  const body = { ...request, symbol: normalizeMarketSymbol(request.symbol) }
  return requestJson('/api/personalization/recommendations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, fetcher)
}
