import { normalizeMarketSymbol, type MarketSymbol } from '../types'

export type AssetType = 'BROAD_MARKET_ETF' | 'INDEX_THEME_ETF' | 'SECTOR_ETF' | 'SINGLE_STOCK' | 'LEVERAGED_INVERSE_ETF' | 'QUOTE_ONLY'
export type CapabilityCoverage = 'FULL' | 'PARTIAL' | 'QUOTE_ONLY' | 'UNSUPPORTED'
export type RuleValidationStatus = 'UNVALIDATED' | 'PRELIMINARY' | 'CALIBRATED' | 'VALIDATED'

export interface CapabilityAssessment {
  readonly capabilityCoverage: CapabilityCoverage
  readonly ruleValidationStatus: RuleValidationStatus
  readonly validatedSampleCount?: number
  readonly proxiedSectors?: readonly string[]
  readonly reasons: readonly string[]
  readonly assessedAt: string
}

export interface WatchlistQuote {
  readonly price: number
  readonly changePct: number
  readonly marketDataAt: string
  readonly cadence: 'realtime' | 'delayed-15m' | 'eod' | 'unavailable'
  readonly stale: boolean
}

export interface WatchlistItem {
  readonly symbol: MarketSymbol
  readonly displayName: string
  readonly assetType: AssetType
  readonly isCoreAsset: boolean
  readonly isPinned: boolean
  readonly sortOrder: number
  readonly quote?: WatchlistQuote
  readonly assessment: CapabilityAssessment
}

export interface WatchlistCapacity {
  readonly maxSymbols?: number
  readonly usedSymbols?: number
  readonly realtimeSlots?: number
  readonly realtimeUsed?: number
  readonly degradedSymbols?: readonly MarketSymbol[]
}

export interface WatchlistData {
  readonly id: 'default'
  readonly name: string
  readonly items: readonly WatchlistItem[]
  readonly capacity?: WatchlistCapacity
}

export interface SymbolValidationResult {
  readonly valid: true
  readonly profile: {
    readonly symbol: MarketSymbol
    readonly displayName: string
    readonly assetType: AssetType
    readonly exchange?: string
    readonly currency?: string
  }
  readonly assessment: CapabilityAssessment
  readonly cacheExpiresAt?: string
}

interface ApiFailure {
  readonly success: false
  readonly error: { readonly code: string; readonly message: string; readonly field?: string }
}

interface ApiSuccess<T> { readonly success: true; readonly data: T }

export class WatchlistRequestError extends Error {
  readonly status?: number
  readonly code: string
  readonly field?: string

  constructor(message: string, options: { status?: number; code?: string; field?: string } = {}) {
    super(message)
    this.name = 'WatchlistRequestError'
    this.status = options.status
    this.code = options.code ?? 'WATCHLIST_REQUEST_FAILED'
    this.field = options.field
  }
}

async function requestJson<T>(url: string, init: RequestInit, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(url, { ...init, headers: { Accept: 'application/json', ...init.headers } })
  } catch (error) {
    throw new WatchlistRequestError(error instanceof Error ? error.message : '无法连接自选服务')
  }

  let payload: ApiSuccess<T> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<T> | ApiFailure
  } catch {
    throw new WatchlistRequestError(`自选服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new WatchlistRequestError(`自选服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new WatchlistRequestError(failure?.message ?? `自选服务响应异常（HTTP ${response.status}）`, {
      status: response.status,
      code: failure?.code,
      field: failure?.field,
    })
  }
  return payload.data
}

const jsonHeaders = { 'Content-Type': 'application/json' }

export function requestWatchlist(fetcher: typeof fetch = fetch) {
  return requestJson<WatchlistData>('/api/watchlists/default', {}, fetcher)
}

export async function validateWatchlistSymbol(value: string, fetcher: typeof fetch = fetch): Promise<SymbolValidationResult> {
  const symbol = normalizeMarketSymbol(value)
  const data = await requestJson<SymbolValidationResult | (Omit<SymbolValidationResult['profile'], 'symbol'> & {
    symbol: MarketSymbol
    assessment: CapabilityAssessment
    cacheExpiresAt?: string
  })>(`/api/symbols/validate?symbol=${encodeURIComponent(symbol)}`, {}, fetcher)
  if ('profile' in data) return data
  return {
    valid: true,
    profile: {
      symbol: data.symbol,
      displayName: data.displayName,
      assetType: data.assetType,
      exchange: data.exchange,
      currency: data.currency,
    },
    assessment: data.assessment,
    cacheExpiresAt: data.cacheExpiresAt,
  }
}

export function addWatchlistItem(value: string, fetcher: typeof fetch = fetch) {
  const symbol = normalizeMarketSymbol(value)
  return requestJson<unknown>('/api/watchlists/default/items', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ symbol }),
  }, fetcher)
}

export function deleteWatchlistItem(value: string, fetcher: typeof fetch = fetch) {
  const symbol = normalizeMarketSymbol(value)
  return requestJson<unknown>(`/api/watchlists/default/items/${encodeURIComponent(symbol)}`, { method: 'DELETE' }, fetcher)
}

export function reorderWatchlist(values: readonly string[], fetcher: typeof fetch = fetch) {
  const symbols = values.map(normalizeMarketSymbol)
  return requestJson<unknown>('/api/watchlists/default/order', {
    method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ symbols }),
  }, fetcher)
}
