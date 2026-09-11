import { fetchJson, safeErrorMessage } from './http.ts'
import type { BarsBySymbol, MarketBar, ProviderResult } from './types.ts'

const ALPACA_DATA_URL = 'https://data.alpaca.markets/v2/stocks/bars'

interface AlpacaConfig {
  keyId?: string
  secretKey?: string
  requestDeadlineMs?: number
}

const DEFAULT_COLLECTION_DEADLINE_MS = 60_000

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeBar(value: unknown): MarketBar | undefined {
  if (!value || typeof value !== 'object') return undefined
  const bar = value as Record<string, unknown>

  if (
    typeof bar.t !== 'string'
    || Number.isNaN(Date.parse(bar.t))
    || !isFiniteNumber(bar.o)
    || !isFiniteNumber(bar.h)
    || !isFiniteNumber(bar.l)
    || !isFiniteNumber(bar.c)
    || !isFiniteNumber(bar.v)
  ) {
    return undefined
  }

  return {
    timestamp: bar.t,
    open: bar.o,
    high: bar.h,
    low: bar.l,
    close: bar.c,
    volume: bar.v,
    ...(isFiniteNumber(bar.vw) ? { vwap: bar.vw } : {}),
  }
}

export function parseAlpacaBars(payload: unknown): BarsBySymbol {
  if (!payload || typeof payload !== 'object') return {}
  const bars = (payload as { bars?: unknown }).bars
  if (!bars || typeof bars !== 'object') return {}

  return Object.fromEntries(
    Object.entries(bars as Record<string, unknown>)
      .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
      .map(([symbol, rawBars]) => [
        symbol,
        rawBars
          .map(normalizeBar)
          .filter((bar): bar is MarketBar => Boolean(bar))
          .sort((left, right) => left.timestamp.localeCompare(right.timestamp)),
      ]),
  )
}

function mergeBars(pages: readonly BarsBySymbol[]): BarsBySymbol {
  const symbols = [...new Set(pages.flatMap((page) => Object.keys(page)))]
  return Object.fromEntries(symbols.map((symbol) => [
    symbol,
    pages
      .flatMap((page) => page[symbol] ?? [])
      .sort((left, right) => left.timestamp.localeCompare(right.timestamp)),
  ]))
}

function nextPageToken(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const token = (payload as { next_page_token?: unknown }).next_page_token
  return typeof token === 'string' && token.length > 0 ? token : undefined
}

export class AlpacaProvider {
  readonly keyId?: string
  readonly secretKey?: string
  readonly requestDeadlineMs: number

  constructor(config: AlpacaConfig) {
    this.keyId = config.keyId
    this.secretKey = config.secretKey
    this.requestDeadlineMs = config.requestDeadlineMs ?? DEFAULT_COLLECTION_DEADLINE_MS
  }

  async getBars(
    symbols: readonly string[],
    timeframe: '5Min' | '1Day',
    start: Date,
    end: Date,
  ): Promise<ProviderResult<BarsBySymbol>> {
    if (!this.keyId || !this.secretKey) {
      return {
        status: {
          id: 'alpaca',
          label: 'Alpaca SIP',
          ok: false,
          cadence: 'delayed-15m',
          message: '缺少 Alpaca API 密钥',
        },
      }
    }

    const url = new URL(ALPACA_DATA_URL)
    url.searchParams.set('symbols', symbols.join(','))
    url.searchParams.set('timeframe', timeframe)
    url.searchParams.set('start', start.toISOString())
    url.searchParams.set('end', end.toISOString())
    url.searchParams.set('feed', 'sip')
    url.searchParams.set('adjustment', 'all')
    url.searchParams.set('sort', 'asc')
    url.searchParams.set('limit', '10000')

    const collectionController = new AbortController()
    const collectionDeadline = setTimeout(() => collectionController.abort(), this.requestDeadlineMs)

    try {
      const pages: BarsBySymbol[] = []
      const seenTokens = new Set<string>()
      let pageToken: string | undefined
      for (let page = 0; page < 100; page += 1) {
        if (pageToken) url.searchParams.set('page_token', pageToken)
        else url.searchParams.delete('page_token')
        const payload = await fetchJson(url, {
          signal: collectionController.signal,
          headers: {
            'APCA-API-KEY-ID': this.keyId,
            'APCA-API-SECRET-KEY': this.secretKey,
          },
        })
        pages.push(parseAlpacaBars(payload))
        const nextToken = nextPageToken(payload)
        if (!nextToken) {
          pageToken = undefined
          break
        }
        if (seenTokens.has(nextToken)) throw new Error('Alpaca 分页游标重复')
        seenTokens.add(nextToken)
        pageToken = nextToken
      }
      if (pageToken) throw new Error('Alpaca 分页超过安全上限')
      const data = mergeBars(pages)
      const updatedAt = Object.values(data)
        .flatMap((bars) => bars.at(-1)?.timestamp ?? [])
        .sort()
        .at(-1)

      if (!updatedAt) throw new Error('响应中没有可用行情')

      return {
        data,
        status: {
          id: 'alpaca',
          label: 'Alpaca 完整 SIP',
          ok: true,
          cadence: 'delayed-15m',
          message: '完整市场行情，约延迟 15 分钟',
          updatedAt,
        },
      }
    } catch (error) {
      return {
        status: {
          id: 'alpaca',
          label: 'Alpaca SIP',
          ok: false,
          cadence: 'delayed-15m',
          message: safeErrorMessage(error),
        },
      }
    } finally {
      clearTimeout(collectionDeadline)
    }
  }
}
