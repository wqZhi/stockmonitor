import { normalizeMarketSymbol } from '../types'
import type { WheelStrategy } from './wheel'

export interface WheelMarketStatus {
  readonly configured: boolean
  readonly mode: 'PAPER'
  readonly provider: 'ALPACA'
  readonly tradingEnabled: false
  readonly marketDataFeed: 'indicative'
}

export interface WheelMarketPosition {
  readonly symbol: string
  readonly assetClass: 'us_equity' | 'us_option'
  readonly qty: number
  readonly averageEntryPriceCents: number
  readonly marketValueCents: number
}

export interface WheelMarketAccount {
  readonly status: string
  readonly cashCents: number
  readonly buyingPowerCents: number
  readonly optionsBuyingPowerCents: number
  readonly positions: readonly WheelMarketPosition[]
}

export interface WheelOptionCandidate {
  readonly optionSymbol: string
  readonly type: 'put' | 'call'
  readonly size: number
  readonly feed: 'indicative'
  readonly strategy: WheelStrategy
  readonly expirationDate: string
  readonly dte: number
  readonly strikePriceCents: number
  readonly bidCents: number
  readonly askCents: number
  readonly deltaBps: number
  readonly ivBps: number
  readonly quoteAt: string
}

export interface WheelMarketOptions {
  readonly symbol: string
  readonly underlyingPriceCents: number
  readonly marketDataAt: string
  readonly feed: 'indicative'
  readonly contracts: readonly WheelOptionCandidate[]
}

interface ApiFailure { readonly success: false; readonly error?: { readonly code?: string; readonly message?: string } }
interface ApiSuccess<T> { readonly success: true; readonly data: T }

export class WheelMarketRequestError extends Error {
  constructor(message: string, readonly code = 'WHEEL_MARKET_REQUEST_FAILED', readonly status?: number) {
    super(message)
    this.name = 'WheelMarketRequestError'
  }
}

async function request<T>(path: string, fetcher: typeof fetch): Promise<T> {
  let response: Response
  try {
    response = await fetcher(typeof window === 'undefined' ? new URL(path, 'http://localhost').toString() : path, {
      headers: { Accept: 'application/json' },
    })
  } catch (error) {
    throw new WheelMarketRequestError(error instanceof Error ? error.message : '无法连接只读行情服务')
  }
  let payload: ApiSuccess<T> | ApiFailure
  try { payload = await response.json() as ApiSuccess<T> | ApiFailure } catch {
    throw new WheelMarketRequestError(`只读行情服务返回无效数据（HTTP ${response.status}）`, 'INVALID_RESPONSE', response.status)
  }
  if (!payload || typeof payload !== 'object' || typeof payload.success !== 'boolean') {
    throw new WheelMarketRequestError(`只读行情服务返回无效数据（HTTP ${response.status}）`, 'INVALID_RESPONSE', response.status)
  }
  if (!response.ok || !payload.success) {
    const error = payload.success ? undefined : payload.error
    throw new WheelMarketRequestError(error?.message ?? `只读行情服务响应异常（HTTP ${response.status}）`, error?.code, response.status)
  }
  return payload.data
}

export function requestWheelMarketStatus(fetcher: typeof fetch = fetch): Promise<WheelMarketStatus> {
  return request('/api/wheel/market/status', fetcher)
}

export function requestWheelMarketAccount(fetcher: typeof fetch = fetch): Promise<WheelMarketAccount> {
  return request('/api/wheel/market/account', fetcher)
}

export function requestWheelMarketOptions(
  symbol: string,
  strategy: WheelStrategy,
  dteMin = 30,
  dteMax = 45,
  fetcher: typeof fetch = fetch,
): Promise<WheelMarketOptions> {
  const normalized = normalizeMarketSymbol(symbol)
  const query = new URLSearchParams({ symbol: normalized, strategy, dteMin: String(dteMin), dteMax: String(dteMax) })
  return request(`/api/wheel/market/options?${query.toString()}`, fetcher)
}
