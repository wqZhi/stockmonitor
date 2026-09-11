import { normalizeMarketSymbol, type MarketSymbol } from '../types'
import type { CapabilityCoverage, RuleValidationStatus } from './watchlist'

export type MissingSingleStockCapability =
  | 'SECTOR_BENCHMARK'
  | 'FUNDAMENTALS_AND_VALUATION'
  | 'EARNINGS_EXPECTATIONS'
  | 'COMPANY_NEWS_AND_EVENTS'

export type DrawdownClassification =
  | 'NOT_IN_DRAWDOWN'
  | 'SECTOR_CYCLE'
  | 'STOCK_SPECIFIC'
  | 'BROAD_MARKET'
  | 'UNMAPPED'
  | 'INSUFFICIENT_DATA'

/**
 * Stock / sector / market drawdown side by side. Answers whether the whole sector is
 * down with it or it is down alone — the one distinction a price chart cannot make.
 * This is one dimension of a sector benchmark, not the whole thing: SECTOR_BENCHMARK
 * stays in `missingCapabilities` because valuation and fundamentals are still absent.
 */
export interface DrawdownDecomposition {
  readonly symbol: string
  readonly sectorEtf?: string
  readonly sectorLabel?: string
  readonly stockDrawdownPct?: number
  readonly sectorDrawdownPct?: number
  readonly marketDrawdownPct?: number
  readonly excessVsSectorPct?: number
  readonly sectorExcessVsMarketPct?: number
  readonly classification: DrawdownClassification
  readonly reason: string
}

export type SafetyRating = 'RESILIENT' | 'MODERATE' | 'HIGH_RISK' | 'INSUFFICIENT_DATA'

/**
 * Four readings from SEC XBRL answering one question: could this company go to zero?
 * Absent when the SEC lookup failed or the company is not in the official map — an
 * absent rating means "not checked", never "safe".
 */
export interface FinancialSafety {
  readonly symbol: string
  readonly rating: SafetyRating
  readonly reasons: readonly string[]
  readonly asOf?: string
  readonly operatingCashFlow?: number
  readonly netDebtToEbitda?: number
  readonly interestCoverage?: number
  readonly cashToShortTermDebt?: number
  readonly missing?: readonly string[]
}

export interface GridBand {
  readonly drawdownPct: number
  readonly amountCents: number
  readonly cumulativeAmountCents: number
  readonly cumulativePositionBps: number
  readonly triggered: boolean
}

/**
 * A pre-committed ladder, not a buy signal. It forecasts nothing — the trigger is the
 * drawdown itself. Absent when portfolio inputs have not been saved; BLOCKED when
 * either gate (sector cycle, solvency) fails.
 */
export interface DrawdownGridPlan {
  readonly symbol: string
  readonly status: 'ELIGIBLE' | 'BLOCKED'
  readonly blockedReason?: string
  readonly currentDrawdownPct?: number
  readonly deepestTriggeredPct?: number
  readonly bands: readonly GridBand[]
  readonly totalAllocationCents: number
  readonly maxPositionBps: number
  readonly notes: readonly string[]
}

export interface ValuationPoint {
  readonly date: string
  readonly price: number
  readonly eps: number
  readonly pe: number
}

/**
 * Today's earnings multiple against the company's own point-in-time history.
 * Displayed only — it gates nothing, and the drawdown grid does not read it.
 */
export interface ValuationPercentile {
  readonly symbol: string
  readonly status: 'AVAILABLE' | 'INSUFFICIENT_DATA' | 'NOT_MEANINGFUL'
  readonly reason: string
  readonly currentPe?: number
  readonly percentile?: number
  readonly medianPe?: number
  readonly minPe?: number
  readonly maxPe?: number
  readonly samples?: number
  readonly history?: readonly ValuationPoint[]
}

interface SingleStockAnalysisBase {
  readonly drawdownDecomposition: DrawdownDecomposition
  readonly financialSafety?: FinancialSafety
  readonly valuation?: ValuationPercentile
  readonly drawdownGrid?: DrawdownGridPlan
  readonly symbol: MarketSymbol
  readonly displayName: string
  readonly assetType: 'SINGLE_STOCK'
  readonly capabilityCoverage: Extract<CapabilityCoverage, 'PARTIAL' | 'QUOTE_ONLY'>
  readonly ruleValidationStatus: Extract<RuleValidationStatus, 'UNVALIDATED'>
  readonly templateVersion: 'single-stock-partial-v1'
  readonly marketDataAt: string
  readonly provider: {
    readonly id: 'alpaca'
    readonly label: string
    readonly cadence: 'daily'
  }
  readonly freshness: {
    readonly status: 'FRESH' | 'STALE'
    readonly asOf: string
  }
  readonly profile: {
    readonly primaryExchange: string | null
    readonly sicCode: string | null
    readonly sicDescription: string | null
    readonly source: 'massive'
    readonly verifiedAt: string
  }
  readonly missingCapabilities: readonly MissingSingleStockCapability[]
}

export interface SingleStockPartialAnalysis extends SingleStockAnalysisBase {
  readonly capabilityCoverage: 'PARTIAL'
  readonly observation: {
    readonly latestClose: number
    readonly dailyChangePct: number
    readonly return20dPct: number
    readonly relativeVolume20d: number
    readonly realizedVolatility20dPct: number
    readonly spyReturn20dPct: number
    readonly relativeStrength20dPct: number
    readonly alignedSessions: 21
  }
}

export interface SingleStockQuoteOnlyAnalysis extends SingleStockAnalysisBase {
  readonly capabilityCoverage: 'QUOTE_ONLY'
  readonly quote: null | {
    readonly latestClose: number
    readonly dailyChangePct: number
  }
  readonly reason: string
}

export type SingleStockAnalysis = SingleStockPartialAnalysis | SingleStockQuoteOnlyAnalysis

interface ApiFailure {
  readonly success: false
  readonly error: { readonly code: string; readonly message: string }
}

interface ApiSuccess<T> { readonly success: true; readonly data: T }

const missingCapabilities = new Set<MissingSingleStockCapability>([
  'SECTOR_BENCHMARK', 'FUNDAMENTALS_AND_VALUATION', 'EARNINGS_EXPECTATIONS', 'COMPANY_NEWS_AND_EVENTS',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(value).every((key) => keys.includes(key))
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))
}

function parseSingleStockAnalysis(value: unknown, requestedSymbol: MarketSymbol): SingleStockAnalysis | undefined {
  if (!isRecord(value) || value.symbol !== requestedSymbol || typeof value.displayName !== 'string'
    || value.assetType !== 'SINGLE_STOCK' || !['PARTIAL', 'QUOTE_ONLY'].includes(String(value.capabilityCoverage))
    || value.ruleValidationStatus !== 'UNVALIDATED' || value.templateVersion !== 'single-stock-partial-v1'
    || !isTimestamp(value.marketDataAt) || !isRecord(value.provider) || !hasOnlyKeys(value.provider, ['id', 'label', 'cadence']) || value.provider.id !== 'alpaca'
    || value.provider.label !== 'Alpaca 完整 SIP' || value.provider.cadence !== 'daily'
    || !isRecord(value.freshness) || !hasOnlyKeys(value.freshness, ['status', 'asOf']) || !['FRESH', 'STALE'].includes(String(value.freshness.status))
    || !isTimestamp(value.freshness.asOf) || !isRecord(value.profile) || !hasOnlyKeys(value.profile, ['primaryExchange', 'sicCode', 'sicDescription', 'source', 'verifiedAt'])
    || !(typeof value.profile.primaryExchange === 'string' || value.profile.primaryExchange === null)
    || !(typeof value.profile.sicCode === 'string' || value.profile.sicCode === null)
    || !(typeof value.profile.sicDescription === 'string' || value.profile.sicDescription === null)
    || value.profile.source !== 'massive' || !isTimestamp(value.profile.verifiedAt)
    || !Array.isArray(value.missingCapabilities) || value.missingCapabilities.length !== missingCapabilities.size
    || !value.missingCapabilities.every((item): item is MissingSingleStockCapability => typeof item === 'string' && missingCapabilities.has(item as MissingSingleStockCapability))) return undefined

  if (new Set(value.missingCapabilities).size !== missingCapabilities.size) return undefined

  const commonKeys = ['symbol', 'displayName', 'assetType', 'capabilityCoverage', 'ruleValidationStatus', 'templateVersion', 'marketDataAt', 'provider', 'freshness', 'profile', 'missingCapabilities']
  if (value.capabilityCoverage === 'PARTIAL') {
    const observation = value.observation
    if (!hasOnlyKeys(value, [...commonKeys, 'observation']) || !isRecord(observation)
      || !hasOnlyKeys(observation, ['latestClose', 'dailyChangePct', 'return20dPct', 'relativeVolume20d', 'realizedVolatility20dPct', 'spyReturn20dPct', 'relativeStrength20dPct', 'alignedSessions'])
      || !['latestClose', 'dailyChangePct', 'return20dPct', 'relativeVolume20d', 'realizedVolatility20dPct', 'spyReturn20dPct', 'relativeStrength20dPct'].every((key) => isFiniteNumber(observation[key]))
      || observation.alignedSessions !== 21) return undefined
  } else {
    if (!hasOnlyKeys(value, [...commonKeys, 'quote', 'reason']) || typeof value.reason !== 'string') return undefined
    if (value.quote !== null && (!isRecord(value.quote) || !hasOnlyKeys(value.quote, ['latestClose', 'dailyChangePct'])
      || !isFiniteNumber(value.quote.latestClose) || !isFiniteNumber(value.quote.dailyChangePct))) return undefined
  }
  return value as unknown as SingleStockAnalysis
}

export class SingleStockAnalysisRequestError extends Error {
  readonly status?: number
  readonly code: string

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'SingleStockAnalysisRequestError'
    this.status = options.status
    this.code = options.code ?? 'SINGLE_STOCK_ANALYSIS_REQUEST_FAILED'
  }
}

async function requestJson<T>(url: string, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(url, { headers: { Accept: 'application/json' } })
  } catch (error) {
    throw new SingleStockAnalysisRequestError(error instanceof Error ? error.message : '无法连接单股观察服务')
  }

  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new SingleStockAnalysisRequestError(`单股观察服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new SingleStockAnalysisRequestError(`单股观察服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new SingleStockAnalysisRequestError(failure?.message ?? `单股观察服务响应异常（HTTP ${response.status}）`, {
      status: response.status,
      code: failure?.code,
    })
  }
  return payload.data
}

export async function requestSingleStockAnalysis(value: string, fetcher: typeof fetch = fetch): Promise<SingleStockAnalysis> {
  const symbol = normalizeMarketSymbol(value)
  const data = await requestJson<unknown>(`/api/single-stock-analyses/${encodeURIComponent(symbol)}`, fetcher)
  const parsed = parseSingleStockAnalysis(data, symbol)
  if (!parsed) throw new SingleStockAnalysisRequestError('单股观察服务返回无效数据')
  return parsed
}
