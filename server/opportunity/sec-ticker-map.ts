import { isAllowedSecUrl, validateSecUserAgent, type SecFetch } from './sec-source.ts'

export const SEC_TICKER_MAP_URL = 'https://www.sec.gov/files/company_tickers.json'

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const CIK_PATTERN = /^\d{1,10}$/
const TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/

export type SecTickerMapErrorCode =
  | 'SEC_TICKER_MAP_INVALID_CONFIG'
  | 'SEC_TICKER_MAP_INVALID_URL'
  | 'SEC_TICKER_MAP_HTTP_ERROR'
  | 'SEC_TICKER_MAP_TIMEOUT'
  | 'SEC_TICKER_MAP_TOO_LARGE'
  | 'SEC_TICKER_MAP_INVALID_RESPONSE'
  | 'SEC_TICKER_MAP_REQUEST_FAILED'

export class SecTickerMapError extends Error {
  constructor(readonly code: SecTickerMapErrorCode, message: string) {
    super(message)
    this.name = 'SecTickerMapError'
  }
}

export interface SecTickerRecord {
  readonly cik: string
  readonly ticker: string
}

export interface SecTickerResolver {
  readonly tickerForCik: (cik: string) => string | null
  readonly size: number
  readonly ambiguousCount: number
  readonly overrideCount: number
}

export interface SecTickerMapLoaderConfig {
  readonly userAgent: string
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly fetch?: SecFetch
}

export interface SecTickerMapLoader {
  readonly load: () => Promise<ReadonlyArray<SecTickerRecord>>
}

export interface SecTickerResolverLoadResult {
  readonly resolver: SecTickerResolver
  readonly degraded: boolean
  readonly errorCode?: SecTickerMapErrorCode
}

/** Parse the SEC company_tickers.json payload without guessing invalid rows. */
export function parseSecTickerMap(payload: unknown): ReadonlyArray<SecTickerRecord> {
  if (!isPlainObject(payload)) throw invalidResponse()
  const records: SecTickerRecord[] = []
  for (const row of Object.values(payload)) {
    if (!isPlainObject(row)) throw invalidResponse()
    const cik = normalizeCik(row.cik_str)
    const ticker = normalizeTicker(row.ticker)
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    if (!cik || !ticker || title.length === 0) throw invalidResponse()
    records.push(Object.freeze({ cik, ticker }))
  }
  if (records.length === 0) throw invalidResponse()
  return Object.freeze(records)
}

/** Parse explicit local overrides. They are intentionally strict and never a fallback for a failed official fetch. */
export function parseTickerOverrides(value: string | undefined): ReadonlyArray<SecTickerRecord> {
  if (!value?.trim()) return Object.freeze([])
  let payload: unknown
  try {
    payload = JSON.parse(value)
  } catch {
    throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_RESPONSE', 'SEC_TICKER_MAP_JSON 无效')
  }
  if (!isPlainObject(payload)) {
    throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_RESPONSE', 'SEC_TICKER_MAP_JSON 必须是对象')
  }
  const byCik = new Map<string, string>()
  for (const [rawCik, rawTicker] of Object.entries(payload)) {
    const cik = normalizeCik(rawCik)
    const ticker = normalizeTicker(rawTicker)
    if (!cik || !ticker) {
      throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_RESPONSE', 'SEC_TICKER_MAP_JSON 包含无效 CIK 或 ticker')
    }
    const previous = byCik.get(cik)
    if (previous && previous !== ticker) {
      throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_RESPONSE', 'SEC_TICKER_MAP_JSON 包含冲突映射')
    }
    byCik.set(cik, ticker)
  }
  return Object.freeze(Array.from(byCik, ([cik, ticker]) => Object.freeze({ cik, ticker })))
}

/**
 * Build a read-only resolver. Conflicting official rows are ambiguous and
 * therefore fail closed; an explicit local override may resolve that CIK.
 */
export function createSecTickerResolver(
  officialRecords: ReadonlyArray<SecTickerRecord>,
  overrides: ReadonlyArray<SecTickerRecord> = Object.freeze([]),
): SecTickerResolver {
  const resolved = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const record of officialRecords) {
    const previous = resolved.get(record.cik)
    if (ambiguous.has(record.cik)) continue
    if (previous && previous !== record.ticker) {
      resolved.delete(record.cik)
      ambiguous.add(record.cik)
      continue
    }
    resolved.set(record.cik, record.ticker)
  }
  for (const record of overrides) {
    resolved.set(record.cik, record.ticker)
    ambiguous.delete(record.cik)
  }
  const lookup = (cik: string): string | null => {
    const normalized = normalizeCik(cik)
    return normalized ? (resolved.get(normalized) ?? null) : null
  }
  return Object.freeze({
    tickerForCik: lookup,
    size: resolved.size,
    ambiguousCount: ambiguous.size,
    overrideCount: overrides.length,
  })
}

/**
 * Official ticker metadata is enrichment, not the SEC filing source of truth.
 * Keep the worker alive when this optional download is unavailable; unresolved
 * CIKs remain fail-closed and explicit local overrides remain usable.
 */
export async function loadSecTickerResolver(
  loader: SecTickerMapLoader,
  overrides: ReadonlyArray<SecTickerRecord> = Object.freeze([]),
): Promise<SecTickerResolverLoadResult> {
  try {
    const records = await loader.load()
    return Object.freeze({ resolver: createSecTickerResolver(records, overrides), degraded: false })
  } catch (error) {
    return Object.freeze({
      resolver: createSecTickerResolver(Object.freeze([]), overrides),
      degraded: true,
      errorCode: error instanceof SecTickerMapError ? error.code : 'SEC_TICKER_MAP_REQUEST_FAILED',
    })
  }
}

export function createSecTickerMapLoader(config: SecTickerMapLoaderConfig): SecTickerMapLoader {
  let userAgent: string
  try {
    userAgent = validateSecUserAgent(config.userAgent)
  } catch {
    throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_CONFIG', 'SEC User-Agent 配置无效')
  }
  const timeoutMs = positiveInteger(config.timeoutMs, DEFAULT_TIMEOUT_MS)
  const maxResponseBytes = positiveInteger(config.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES)
  const fetchImplementation = config.fetch ?? globalThis.fetch.bind(globalThis)
  const url = new URL(SEC_TICKER_MAP_URL)
  if (!isAllowedSecUrl(url)) throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_URL', 'SEC ticker 映射 URL 不在 allowlist 中')
  let cached: Promise<ReadonlyArray<SecTickerRecord>> | undefined

  return Object.freeze({
    load: () => {
      cached ??= fetchTickerMap(fetchImplementation, userAgent, url, timeoutMs, maxResponseBytes)
      return cached
    },
  })
}

async function fetchTickerMap(
  fetchImplementation: SecFetch,
  userAgent: string,
  url: URL,
  timeoutMs: number,
  maxResponseBytes: number,
): Promise<ReadonlyArray<SecTickerRecord>> {
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const fetchPromise = fetchImplementation(url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: Object.freeze({
        Accept: 'application/json',
        'User-Agent': userAgent,
      }),
    })
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
        reject(new SecTickerMapError('SEC_TICKER_MAP_TIMEOUT', 'SEC ticker 映射请求超时'))
      }, timeoutMs)
    })
    const response = await Promise.race([fetchPromise, timeoutPromise])
    if (
      response.redirected
      || (response.status >= 300 && response.status < 400)
      || (response.url && !isAllowedSecUrl(response.url))
      || response.headers.get('location')
    ) {
      throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_URL', 'SEC ticker 映射请求不允许重定向')
    }
    if (!response.ok) throw new SecTickerMapError('SEC_TICKER_MAP_HTTP_ERROR', `SEC ticker 映射请求失败（HTTP ${response.status}）`)
    const body = await readBoundedText(response, maxResponseBytes)
    try {
      return parseSecTickerMap(JSON.parse(body) as unknown)
    } catch (error) {
      if (error instanceof SecTickerMapError) throw error
      throw invalidResponse()
    }
  } catch (error) {
    if (error instanceof SecTickerMapError) throw error
    if (timedOut || controller.signal.aborted || isAbortError(error)) {
      throw new SecTickerMapError('SEC_TICKER_MAP_TIMEOUT', 'SEC ticker 映射请求超时')
    }
    throw new SecTickerMapError('SEC_TICKER_MAP_REQUEST_FAILED', 'SEC ticker 映射暂不可用')
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get('content-length')
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    throw new SecTickerMapError('SEC_TICKER_MAP_TOO_LARGE', 'SEC ticker 映射响应过大')
  }
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new SecTickerMapError('SEC_TICKER_MAP_TOO_LARGE', 'SEC ticker 映射响应过大')
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new SecTickerMapError('SEC_TICKER_MAP_TOO_LARGE', 'SEC ticker 映射响应过大')
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(combined)
}

function normalizeCik(value: unknown): string | null {
  const raw = typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0 ? String(value) : ''
    : typeof value === 'string' ? value.trim().replace(/^CIK/i, '') : ''
  if (!CIK_PATTERN.test(raw) || Number(raw) <= 0) return null
  return raw.padStart(10, '0')
}

function normalizeTicker(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const ticker = value.trim().toUpperCase()
  return TICKER_PATTERN.test(ticker) ? ticker : null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidResponse(): SecTickerMapError {
  return new SecTickerMapError('SEC_TICKER_MAP_INVALID_RESPONSE', 'SEC ticker 映射响应格式无效')
}

function positiveInteger(value: number | undefined, fallback: number): number {
  const normalized = value ?? fallback
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw new SecTickerMapError('SEC_TICKER_MAP_INVALID_CONFIG', 'SEC ticker 映射配置无效')
  }
  return normalized
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}
