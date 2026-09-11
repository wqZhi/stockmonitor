import { safeErrorMessage } from './http.ts'
import type { ProviderResult } from './types.ts'

const CNN_PAGE_URL = 'https://www.cnn.com/markets/fear-and-greed'
const CNN_DATA_URL = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata'
const MAX_JSON_BYTES = 1_000_000
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

export interface FearGreedReading {
  readonly value: number
  readonly rating: string
  readonly timestamp: string
}

export class CnnFearGreedProvider {
  async getFearGreedIndex(): Promise<ProviderResult<FearGreedReading>> {
    try {
      const pageResponse = await fetchWithTimeout(CNN_PAGE_URL, {
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': USER_AGENT },
      })
      ensureOk(pageResponse)

      // This also keeps the parser independently testable without manufacturing a page response.
      if (isJson(pageResponse)) return success(await parseJsonResponse(pageResponse))

      const cookie = cnnChallengeCookie(pageResponse.headers)
      if (!cookie) throw new Error('CNN 页面未下发数据访问 Cookie')
      void pageResponse.body?.cancel()
      const dataResponse = await fetchWithTimeout(CNN_DATA_URL, {
        headers: {
          Accept: 'application/json, text/plain, */*',
          Cookie: cookie,
          Origin: 'https://www.cnn.com',
          Referer: 'https://www.cnn.com/',
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'cross-site',
          'User-Agent': USER_AGENT,
        },
      })
      ensureOk(dataResponse)
      if (!isJson(dataResponse)) throw new Error('CNN 响应不是 JSON')
      return success(await parseJsonResponse(dataResponse))
    } catch (error) {
      return {
        status: { id: 'cnn', label: 'CNN Fear & Greed', ok: false, cadence: 'context', message: safeErrorMessage(error) },
      }
    }
  }
}

function success(data: FearGreedReading): ProviderResult<FearGreedReading> {
  return {
    data,
    status: {
      id: 'cnn', label: 'CNN Fear & Greed', ok: true, cadence: 'context',
      message: 'CNN 页面内部指数数据', updatedAt: data.timestamp,
    },
  }
}

async function parseJsonResponse(response: Response): Promise<FearGreedReading> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BYTES) throw new Error('CNN 响应过大')
  const text = await response.text()
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) throw new Error('CNN 响应过大')
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error('CNN JSON 无法解析')
  }
  if (!payload || typeof payload !== 'object') throw new Error('CNN 数据结构无效')
  const raw = (payload as { fear_and_greed?: unknown }).fear_and_greed
  if (!raw || typeof raw !== 'object') throw new Error('CNN 缺少 Fear & Greed 数据')
  const value = raw as Record<string, unknown>
  if (typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 100) {
    throw new Error('CNN Fear & Greed 分数无效')
  }
  if (typeof value.rating !== 'string' || value.rating.trim() === '') throw new Error('CNN Fear & Greed 评级无效')
  if (typeof value.timestamp !== 'string' || Number.isNaN(Date.parse(value.timestamp))) {
    throw new Error('CNN Fear & Greed 时间戳无效')
  }
  return { value: value.score, rating: value.rating.trim(), timestamp: new Date(value.timestamp).toISOString() }
}

function isJson(response: Response): boolean {
  return response.headers.get('content-type')?.toLowerCase().includes('application/json') === true
}

function ensureOk(response: Response): void {
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
}

function cnnChallengeCookie(headers: Headers): string | undefined {
  const withSetCookie = headers as Headers & { getSetCookie?: () => string[] }
  const values = withSetCookie.getSetCookie?.() ?? (headers.get('set-cookie') ? [headers.get('set-cookie') as string] : [])
  for (const header of values) {
    const match = /(?:^|,\s*)wbdFch=([A-Za-z0-9_-]{1,256})(?:;|,|$)/.exec(header)
    if (match) return `wbdFch=${match[1]}`
  }
  return undefined
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}
