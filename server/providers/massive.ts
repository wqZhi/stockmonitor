import { fetchJson, safeErrorMessage } from './http.ts'
import type { ProviderResult, TickerMetadata } from './types.ts'

export interface IndexReading {
  symbol: 'VIX' | 'VXN'
  value: number
  previous?: number
  timestamp: string
  provider?: 'massive' | 'fred'
}

function parseAggregate(payload: unknown, symbol: IndexReading['symbol']): IndexReading | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const results = (payload as { results?: unknown }).results
  if (!Array.isArray(results)) return undefined
  const valid = results.filter((row): row is { c: number; t: number } => {
    if (!row || typeof row !== 'object') return false
    const candidate = row as Record<string, unknown>
    return typeof candidate.c === 'number' && typeof candidate.t === 'number'
  }).sort((left, right) => left.t - right.t)
  const latest = valid.at(-1)
  if (!latest) return undefined
  return {
    symbol,
    value: latest.c,
    previous: valid.at(-2)?.c,
    timestamp: new Date(latest.t).toISOString(),
  }
}

export class MassiveProvider {
  constructor(private readonly apiKey?: string) {}

  async getVolatilityIndices(start: Date, end: Date): Promise<ProviderResult<readonly IndexReading[]>> {
    if (!this.apiKey) {
      return {
        status: { id: 'massive', label: 'Massive Indices', ok: false, cadence: 'eod', message: '缺少 Massive API 密钥' },
      }
    }

    try {
      const readings = await Promise.all((['VIX', 'VXN'] as const).map(async (symbol) => {
        const url = new URL(`https://api.massive.com/v2/aggs/ticker/I:${symbol}/range/1/day/${dateOnly(start)}/${dateOnly(end)}`)
        url.searchParams.set('adjusted', 'true')
        url.searchParams.set('sort', 'desc')
        url.searchParams.set('limit', '2')
        url.searchParams.set('apiKey', this.apiKey ?? '')
        return parseAggregate(await fetchJson(url), symbol)
      }))
      const data = readings.filter((reading): reading is IndexReading => Boolean(reading))
      if (data.length === 0) throw new Error('免费方案未返回 VIX/VXN 数据')

      return {
        data,
        status: {
          id: 'massive',
          label: 'Massive Indices',
          ok: true,
          cadence: 'eod',
          message: data.length === 2 ? 'VIX/VXN 收盘数据' : '仅部分波动率指数可用',
          updatedAt: data.map((item) => item.timestamp).sort().at(-1),
        },
      }
    } catch (error) {
      return {
        status: {
          id: 'massive',
          label: 'Massive Indices',
          ok: false,
          cadence: 'eod',
          message: safeErrorMessage(error),
        },
      }
    }
  }

  async getTickerMetadata(symbol: string): Promise<ProviderResult<TickerMetadata>> {
    if (!this.apiKey) {
      return { status: { id: 'massive', label: 'Massive Reference', ok: false, cadence: 'daily', message: '缺少 Massive API 密钥' } }
    }
    try {
      const url = new URL(`https://api.massive.com/v3/reference/tickers/${encodeURIComponent(symbol)}`)
      url.searchParams.set('apiKey', this.apiKey)
      const data = parseTickerMetadata(await fetchJson(url))
      if (!data) throw new Error('证券元数据不完整')
      return {
        data,
        status: { id: 'massive', label: 'Massive Reference', ok: true, cadence: 'daily', message: '证券元数据已验证' },
      }
    } catch (error) {
      return { status: { id: 'massive', label: 'Massive Reference', ok: false, cadence: 'daily', message: safeErrorMessage(error) } }
    }
  }
}

function parseTickerMetadata(payload: unknown): TickerMetadata | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const results = (payload as { results?: unknown }).results
  if (!results || typeof results !== 'object') return undefined
  const value = results as Record<string, unknown>
  if (
    typeof value.ticker !== 'string' || typeof value.name !== 'string' || typeof value.type !== 'string'
    || typeof value.market !== 'string' || typeof value.locale !== 'string'
    || typeof value.currency_name !== 'string' || typeof value.active !== 'boolean'
  ) return undefined
  return {
    symbol: value.ticker.toUpperCase(), displayName: value.name, type: value.type.toUpperCase(),
    market: value.market.toLowerCase(), locale: value.locale.toLowerCase(),
    currency: value.currency_name.toLowerCase(), active: value.active,
    ...(typeof value.primary_exchange === 'string' && value.primary_exchange.trim()
      ? { primaryExchange: value.primary_exchange.trim().toUpperCase() } : {}),
    ...(typeof value.sic_code === 'string' && value.sic_code.trim() ? { sicCode: value.sic_code.trim() } : {}),
    ...(typeof value.sic_description === 'string' && value.sic_description.trim()
      ? { sicDescription: value.sic_description.trim() } : {}),
  }
}

function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10)
}
