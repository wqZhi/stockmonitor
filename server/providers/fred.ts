import { fetchJson, safeErrorMessage } from './http.ts'
import type { IndexReading } from './massive.ts'
import type { ProviderResult } from './types.ts'

export interface FredReading {
  readonly series: 'DGS10'
  readonly value: number
  readonly previous?: number
  readonly timestamp: string
}

export class FredProvider {
  constructor(private readonly apiKey?: string) {}

  async getTenYearYield(): Promise<ProviderResult<FredReading>> {
    if (!this.apiKey) {
      return {
        status: { id: 'fred', label: 'FRED', ok: false, cadence: 'daily', message: '缺少 FRED API 密钥' },
      }
    }

    const url = new URL('https://api.stlouisfed.org/fred/series/observations')
    url.searchParams.set('series_id', 'DGS10')
    url.searchParams.set('api_key', this.apiKey)
    url.searchParams.set('file_type', 'json')
    url.searchParams.set('sort_order', 'desc')
    url.searchParams.set('limit', '10')

    try {
      const payload = await fetchJson(url)
      const observations = payload && typeof payload === 'object'
        ? (payload as { observations?: unknown }).observations
        : undefined
      if (!Array.isArray(observations)) throw new Error('FRED 响应格式无效')
      const valid = parseValidObservations(observations)
      const latest = valid[0]
      if (!latest) throw new Error('没有可用的十年期收益率')
      const data: FredReading = {
        series: 'DGS10',
        value: latest.value,
        ...(valid[1] ? { previous: valid[1].value } : {}),
        timestamp: `${latest.date}T21:00:00.000Z`,
      }

      return {
        data,
        status: {
          id: 'fred',
          label: 'FRED',
          ok: true,
          cadence: 'daily',
          message: '美国十年期国债收益率（日频）',
          updatedAt: data.timestamp,
        },
      }
    } catch (error) {
      return {
        status: { id: 'fred', label: 'FRED', ok: false, cadence: 'daily', message: safeErrorMessage(error) },
      }
    }
  }

  async getVolatilityIndices(): Promise<ProviderResult<readonly IndexReading[]>> {
    if (!this.apiKey) {
      return {
        status: { id: 'fred', label: 'FRED Volatility', ok: false, cadence: 'daily', message: '缺少 FRED API 密钥' },
      }
    }

    try {
      const readings = await Promise.all(([
        ['VIXCLS', 'VIX'],
        ['VXNCLS', 'VXN'],
      ] as const).map(async ([series, symbol]) => {
        const payload = await fetchJson(this.observationsUrl(series))
        return parseVolatilityReading(payload, symbol)
      }))
      const data = readings.filter((reading): reading is IndexReading => reading !== undefined)
      if (data.length !== 2) throw new Error('FRED 未返回完整的 VIX/VXN 数据')
      return {
        data,
        status: {
          id: 'fred',
          label: 'FRED Volatility',
          ok: true,
          cadence: 'daily',
          message: 'VIX/VXN 官方日收盘数据',
          updatedAt: data.map(({ timestamp }) => timestamp).sort().at(-1),
        },
      }
    } catch (error) {
      return {
        status: { id: 'fred', label: 'FRED Volatility', ok: false, cadence: 'daily', message: safeErrorMessage(error) },
      }
    }
  }

  /** 整段日频序列，升序。缺失值（FRED 的 "."）被丢弃，不补。 */
  async getSeries(seriesId: string, start: string): Promise<readonly { readonly date: string; readonly value: number }[]> {
    if (!this.apiKey) throw new Error('缺少 FRED API 密钥')
    const url = new URL('https://api.stlouisfed.org/fred/series/observations')
    url.searchParams.set('series_id', seriesId)
    url.searchParams.set('api_key', this.apiKey)
    url.searchParams.set('file_type', 'json')
    url.searchParams.set('observation_start', start)
    const payload = await fetchJson(url)
    const observations = payload && typeof payload === 'object' ? (payload as { observations?: unknown }).observations : undefined
    if (!Array.isArray(observations)) throw new Error(`FRED ${seriesId} 响应格式无效`)
    return parseValidObservations(observations)
  }

  private observationsUrl(series: 'VIXCLS' | 'VXNCLS'): URL {
    const url = new URL('https://api.stlouisfed.org/fred/series/observations')
    url.searchParams.set('series_id', series)
    url.searchParams.set('api_key', this.apiKey ?? '')
    url.searchParams.set('file_type', 'json')
    url.searchParams.set('sort_order', 'desc')
    url.searchParams.set('limit', '10')
    return url
  }
}

function parseVolatilityReading(payload: unknown, symbol: IndexReading['symbol']): IndexReading | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const observations = (payload as { observations?: unknown }).observations
  if (!Array.isArray(observations)) return undefined
  const valid = parseValidObservations(observations)
  const latest = valid[0]
  if (!latest) return undefined
  return {
    symbol,
    value: latest.value,
    ...(valid[1] ? { previous: valid[1].value } : {}),
    timestamp: `${latest.date}T21:00:00.000Z`,
  }
}

function parseValidObservations(observations: readonly unknown[]): readonly { readonly date: string; readonly value: number }[] {
  return observations.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const candidate = item as Record<string, unknown>
    const value = typeof candidate.value === 'string' && candidate.value.trim() !== ''
      ? Number(candidate.value)
      : Number.NaN
    const date = typeof candidate.date === 'string' ? candidate.date : ''
    return date !== '' && !Number.isNaN(Date.parse(`${date}T21:00:00.000Z`)) && Number.isFinite(value)
      ? [{ date, value }]
      : []
  })
}
