import { createHash } from 'node:crypto'

/**
 * SEC source adapter.
 *
 * This module deliberately stops at source normalization. It does not inspect
 * filing prose or infer clinical facts. The worker that owns this adapter can
 * persist the returned immutable source items and pass the document URL to a
 * separate, versioned facts extractor.
 */

const SEC_ALLOWED_HOSTS = new Set(['sec.gov', 'www.sec.gov', 'data.sec.gov'])
const SEC_ARCHIVE_HOSTS = new Set(['sec.gov', 'www.sec.gov'])
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 500
const MAX_USER_AGENT_LENGTH = 512
const SEC_ACCEPT_HEADER = 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9'
const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/

export type SecForm = '8-K' | '6-K'

export interface NormalizedSecSourceItem {
  readonly accessionNumber: string
  readonly cik: string
  readonly form: SecForm
  readonly acceptedAt: string
  readonly observedAt: string
  readonly documentUrl: string
  readonly companyName?: string
  readonly title?: string
}

/** Input accepted by the pure item normalizer. Values are intentionally loose
 * because SEC RSS/Atom producers do not use one single field spelling. */
export interface SecSourceItemInput {
  readonly accession?: unknown
  readonly accessionNumber?: unknown
  readonly cik?: unknown
  readonly cikNumber?: unknown
  readonly companyCik?: unknown
  readonly form?: unknown
  readonly formType?: unknown
  readonly filingType?: unknown
  readonly category?: unknown
  readonly title?: unknown
  readonly description?: unknown
  readonly acceptedAt?: unknown
  readonly acceptedDate?: unknown
  readonly acceptanceDateTime?: unknown
  readonly acceptanceDatetime?: unknown
  readonly filingDate?: unknown
  readonly pubDate?: unknown
  readonly published?: unknown
  readonly updated?: unknown
  readonly documentUrl?: unknown
  readonly filingUrl?: unknown
  readonly filingHREF?: unknown
  readonly url?: unknown
  readonly link?: unknown
  readonly companyName?: unknown
  readonly observedAt?: unknown
}

export type SecFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface SecSourceAdapterConfig {
  /** SEC requires a meaningful application identity and contact address. */
  readonly userAgent?: string
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  /** Minimum delay between request starts; SEC fair-access default is 2 req/s. */
  readonly minRequestIntervalMs?: number
  /** Injectable in tests and in an offline replay worker. */
  readonly fetch?: SecFetch
  readonly now?: () => Date
}

export interface FetchedSecDocument {
  readonly documentUrl: string
  readonly text: string
  readonly contentHash: string
}

export type SecSourceErrorCode =
  | 'SEC_USER_AGENT_REQUIRED'
  | 'SEC_INVALID_CONFIG'
  | 'SEC_INVALID_URL'
  | 'SEC_HTTP_ERROR'
  | 'SEC_RESPONSE_TOO_LARGE'
  | 'SEC_TIMEOUT'
  | 'SEC_INVALID_RESPONSE'
  | 'SEC_REQUEST_FAILED'

export class SecSourceError extends Error {
  constructor(readonly code: SecSourceErrorCode, message: string) {
    super(message)
    this.name = 'SecSourceError'
  }
}

export function validateSecUserAgent(value: unknown): string {
  if (
    typeof value !== 'string'
    || value.trim().length < 8
    || value.trim().length > MAX_USER_AGENT_LENGTH
    || /[\r\n]/.test(value)
    || !EMAIL_PATTERN.test(value)
  ) {
    throw new SecSourceError(
      'SEC_USER_AGENT_REQUIRED',
      'SEC User-Agent（SEC_USER_AGENT）必须包含应用名称和可联系的电子邮件地址',
    )
  }
  return value.trim()
}

/**
 * Return true only for HTTPS SEC hosts. This is intentionally stricter than a
 * suffix check: `www.sec.gov.evil.test` and credentials in a URL are rejected.
 */
export function isAllowedSecUrl(input: string | URL): boolean {
  try {
    const url = input instanceof URL ? new URL(input.toString()) : new URL(input)
    return isAllowedSecUrlObject(url)
  } catch {
    return false
  }
}

export function normalizeSecSourceItem(
  input: SecSourceItemInput,
  observedAt?: string | Date,
): NormalizedSecSourceItem {
  if (!isPlainObject(input)) invalidResponse('SEC source item 不是对象')

  const rawDocumentUrl = firstText(input.documentUrl, input.filingUrl, input.filingHREF, input.url, input.link)
  if (!rawDocumentUrl) invalidResponse('SEC source item 缺少文档 URL')
  const documentUrl = normalizeArchiveDocumentUrl(rawDocumentUrl)
  const identityFromUrl = parseArchiveIdentity(documentUrl)

  const accession = normalizeAccession(
    firstText(input.accessionNumber, input.accession)
      ?? findAccessionInText(firstText(input.link, input.url, input.filingHREF)),
  )
  if (!accession) {
    if (!identityFromUrl.accession) invalidResponse('SEC source item 缺少 accession number')
  }
  const normalizedAccession = accession ?? identityFromUrl.accession
  if (!normalizedAccession) invalidResponse('SEC source item 缺少有效 accession number')
  if (identityFromUrl.accession && identityFromUrl.accession !== normalizedAccession) {
    invalidResponse('SEC source item accession 与文档 URL 不一致')
  }

  const cik = normalizeCik(firstText(input.cik, input.cikNumber, input.companyCik))
  const normalizedCik = cik ?? identityFromUrl.cik
  if (!normalizedCik) invalidResponse('SEC source item 缺少 CIK')
  if (identityFromUrl.cik && identityFromUrl.cik !== normalizedCik) {
    invalidResponse('SEC source item CIK 与文档 URL 不一致')
  }

  const form = normalizeForm(
    firstText(input.form, input.formType, input.filingType, input.category, input.description, input.title),
  )
  if (!form) invalidResponse('SEC source item 不是 8-K 或 6-K')

  const acceptedAt = normalizeTimestamp(
    firstValue(
      input.acceptedAt,
      input.acceptedDate,
      input.acceptanceDateTime,
      input.acceptanceDatetime,
      input.filingDate,
      input.pubDate,
      input.published,
      input.updated,
    ),
  )
  if (!acceptedAt) invalidResponse('SEC source item 缺少有效 acceptedAt')

  const observed = normalizeTimestamp(input.observedAt ?? observedAt ?? new Date())
  if (!observed) invalidResponse('SEC source item 缺少有效 observedAt')

  const title = boundedText(input.title, 512)
  const companyName = boundedText(input.companyName, 256)
  return Object.freeze({
    accessionNumber: normalizedAccession,
    cik: normalizedCik,
    form,
    acceptedAt,
    observedAt: observed,
    documentUrl,
    ...(companyName ? { companyName } : {}),
    ...(title ? { title } : {}),
  })
}

/** Parse the small RSS 2.0 / Atom subset exposed by SEC filing feeds. */
export function parseSecFeed(
  xml: string,
  observedAt: string | Date = new Date(),
): readonly NormalizedSecSourceItem[] {
  if (typeof xml !== 'string') invalidResponse('SEC feed 必须是文本')
  const normalizedObservedAt = normalizeTimestamp(observedAt)
  if (!normalizedObservedAt) invalidResponse('SEC feed observedAt 无效')

  const blocks = [...xml.matchAll(/<\s*(item|entry)\b[^>]*>([\s\S]*?)<\s*\/\s*\1\s*>/gi)]
  const items: NormalizedSecSourceItem[] = []
  for (const match of blocks) {
    const block = match[2] ?? ''
    const link = extractLink(block)
    const category = extractCategory(block)
    const candidate: SecSourceItemInput = {
      accession: firstDefinedText(block, ['accessionNumber', 'accession-number', 'accession']),
      cik: firstDefinedText(block, ['cik', 'cikNumber', 'companyCik', 'cik-number']),
      form: firstText(category, firstDefinedText(block, ['formType', 'form-type', 'filingType', 'filing-type'])),
      category,
      title: firstDefinedText(block, ['title']),
      description: firstDefinedText(block, ['description', 'summary', 'content']),
      acceptedAt: firstDefinedText(block, [
        'acceptedAt',
        'acceptedDate',
        'acceptanceDateTime',
        'acceptanceDatetime',
        'acceptance-datetime',
        'filingDate',
        'pubDate',
        'published',
        'updated',
      ]),
      documentUrl: link,
      companyName: firstDefinedText(block, ['companyName', 'company-name', 'issuerName', 'issuer-name']),
      observedAt: normalizedObservedAt,
    }

    try {
      items.push(normalizeSecSourceItem(candidate, normalizedObservedAt))
    } catch {
      // A malformed, out-of-scope or non-SEC entry must never become a source
      // item. The ingestion ledger can record the feed-level parse failure or
      // discarded count without allowing unsafe data to proceed.
    }
  }
  return Object.freeze(items)
}

export class SecSourceAdapter {
  private readonly userAgent: string
  private readonly timeoutMs: number
  private readonly maxResponseBytes: number
  private readonly minRequestIntervalMs: number
  private readonly fetchImplementation: SecFetch
  private readonly now: () => Date
  private nextRequestAt = 0
  private rateLimitTail: Promise<void> = Promise.resolve()

  constructor(config: SecSourceAdapterConfig = {}) {
    const configuredUserAgent = config.userAgent ?? process.env.SEC_USER_AGENT
    this.userAgent = validateSecUserAgent(configuredUserAgent)
    this.timeoutMs = positiveInteger(config.timeoutMs, DEFAULT_TIMEOUT_MS, 'timeoutMs')
    this.maxResponseBytes = positiveInteger(config.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES, 'maxResponseBytes')
    this.minRequestIntervalMs = nonNegativeInteger(config.minRequestIntervalMs, DEFAULT_MIN_REQUEST_INTERVAL_MS, 'minRequestIntervalMs')
    this.fetchImplementation = config.fetch ?? globalThis.fetch.bind(globalThis)
    this.now = config.now ?? (() => new Date())
  }

  async fetchFeed(
    feedUrl: string | URL,
    observedAt: string | Date = this.now(),
  ): Promise<readonly NormalizedSecSourceItem[]> {
    const url = assertAllowedSecUrl(feedUrl)
    await this.waitForRateLimit()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    try {
      const response = await this.fetchImplementation(url, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: Object.freeze({
          Accept: SEC_ACCEPT_HEADER,
          'User-Agent': this.userAgent,
        }),
      })

      if (controller.signal.aborted) throw new SecSourceError('SEC_TIMEOUT', 'SEC 请求超时')
      if (response.redirected) {
        throw new SecSourceError('SEC_INVALID_URL', 'SEC 请求不允许重定向')
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (location) {
          let redirectUrl: URL
          try {
            redirectUrl = new URL(location, url)
          } catch {
            throw new SecSourceError('SEC_INVALID_URL', 'SEC 重定向地址无效')
          }
          if (!isAllowedSecUrlObject(redirectUrl)) {
            throw new SecSourceError('SEC_INVALID_URL', 'SEC 重定向地址不在 allowlist 中')
          }
        }
        throw new SecSourceError('SEC_INVALID_URL', 'SEC 请求不允许重定向')
      }
      if (response.url && !isAllowedSecUrl(response.url)) {
        throw new SecSourceError('SEC_INVALID_URL', 'SEC 响应 URL 不在 SEC allowlist 中')
      }
      if (!response.ok) {
        throw new SecSourceError('SEC_HTTP_ERROR', `SEC 请求失败（HTTP ${response.status}）`)
      }

      const body = await readBoundedText(response, this.maxResponseBytes)
      return parseSecFeed(body, observedAt)
    } catch (error) {
      if (error instanceof SecSourceError) throw error
      if (controller.signal.aborted || isAbortError(error)) {
        throw new SecSourceError('SEC_TIMEOUT', 'SEC 请求超时')
      }
      throw new SecSourceError('SEC_REQUEST_FAILED', 'SEC 数据暂不可用')
    } finally {
      clearTimeout(timer)
    }
  }

  /** Fetch one SEC Archives document and return bounded plain text for rules. */
  async fetchDocument(documentUrl: string | URL): Promise<FetchedSecDocument> {
    const url = assertAllowedArchiveUrl(documentUrl)
    await this.waitForRateLimit()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImplementation(url, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: Object.freeze({
          Accept: 'text/html, application/xhtml+xml, text/plain;q=0.9',
          'User-Agent': this.userAgent,
        }),
      })
      if (controller.signal.aborted) throw new SecSourceError('SEC_TIMEOUT', 'SEC 请求超时')
      if (response.redirected || (response.url && !isAllowedSecUrl(response.url))) {
        throw new SecSourceError('SEC_INVALID_URL', 'SEC 响应 URL 不在 SEC allowlist 中')
      }
      if (!response.ok) throw new SecSourceError('SEC_HTTP_ERROR', `SEC 请求失败（HTTP ${response.status}）`)
      const raw = await readBoundedText(response, this.maxResponseBytes)
      const text = extractSecDocumentText(raw)
      if (text.length === 0) throw new SecSourceError('SEC_INVALID_RESPONSE', 'SEC 文档没有可用正文')
      return Object.freeze({ documentUrl: url.toString(), text, contentHash: sha256(raw) })
    } catch (error) {
      if (error instanceof SecSourceError) throw error
      if (controller.signal.aborted || isAbortError(error)) throw new SecSourceError('SEC_TIMEOUT', 'SEC 请求超时')
      throw new SecSourceError('SEC_REQUEST_FAILED', 'SEC 数据暂不可用')
    } finally {
      clearTimeout(timer)
    }
  }

  private async waitForRateLimit(): Promise<void> {
    let release!: () => void
    const previous = this.rateLimitTail
    this.rateLimitTail = new Promise<void>((resolve) => { release = resolve })
    await previous
    try {
      const delay = Math.max(0, this.nextRequestAt - Date.now())
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
      this.nextRequestAt = Date.now() + this.minRequestIntervalMs
    } finally {
      release()
    }
  }
}

function assertAllowedSecUrl(input: string | URL): URL {
  let url: URL
  try {
    url = input instanceof URL ? new URL(input.toString()) : new URL(input)
  } catch {
    throw new SecSourceError('SEC_INVALID_URL', 'SEC URL 无效')
  }
  if (!isAllowedSecUrlObject(url)) {
    throw new SecSourceError('SEC_INVALID_URL', 'SEC URL 不在 allowlist 中')
  }
  return url
}

function assertAllowedArchiveUrl(input: string | URL): URL {
  const url = assertAllowedSecUrl(input)
  if (!SEC_ARCHIVE_HOSTS.has(url.hostname.toLowerCase()) || !isArchivePath(url.pathname)) {
    throw new SecSourceError('SEC_INVALID_URL', 'SEC 文档 URL 不在 Archives allowlist 中')
  }
  url.search = ''
  url.hash = ''
  return url
}

function isAllowedSecUrlObject(url: URL): boolean {
  return url.protocol === 'https:'
    && SEC_ALLOWED_HOSTS.has(url.hostname.toLowerCase())
    && url.username === ''
    && url.password === ''
    && (url.port === '' || url.port === '443')
}

function normalizeArchiveDocumentUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw, 'https://www.sec.gov/')
  } catch {
    throw new SecSourceError('SEC_INVALID_URL', 'SEC 文档 URL 无效')
  }
  if (!isAllowedSecUrlObject(url) || !SEC_ARCHIVE_HOSTS.has(url.hostname.toLowerCase()) || !isArchivePath(url.pathname)) {
    throw new SecSourceError('SEC_INVALID_URL', 'SEC 文档 URL 不在 Archives allowlist 中')
  }
  url.search = ''
  url.hash = ''
  return url.toString()
}

function isArchivePath(pathname: string): boolean {
  return /^\/Archives\/edgar\/data\/\d{1,10}\/\d{18}\/[^/]+$/i.test(pathname)
    && !pathname.includes('..')
}

function parseArchiveIdentity(documentUrl: string): { readonly cik?: string; readonly accession?: string } {
  const url = new URL(documentUrl)
  const parts = url.pathname.split('/')
  const cik = normalizeCik(parts[4])
  const accession = normalizeAccession(parts[5]) ?? findAccessionInText(parts[6])
  return {
    ...(cik ? { cik } : {}),
    ...(accession ? { accession } : {}),
  }
}

function normalizeAccession(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  const dashed = trimmed.match(/(?:^|[^\d])(\d{10}-\d{2}-\d{6})(?:$|[^\d])/)
  if (dashed) return dashed[1]
  if (/^\d{18}$/.test(trimmed)) {
    return `${trimmed.slice(0, 10)}-${trimmed.slice(10, 12)}-${trimmed.slice(12)}`
  }
  return undefined
}

function findAccessionInText(value: string | undefined): string | undefined {
  if (!value) return undefined
  const dashed = value.match(/\b\d{10}-\d{2}-\d{6}\b/)
  if (dashed) return normalizeAccession(dashed[0])
  const compact = value.match(/\b\d{18}\b/)
  return compact ? normalizeAccession(compact[0]) : undefined
}

function normalizeCik(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim().replace(/^CIK/i, '')
  if (!/^\d{1,10}$/.test(trimmed)) return undefined
  return trimmed.padStart(10, '0')
}

function normalizeForm(value: string | undefined): SecForm | undefined {
  if (!value) return undefined
  const upper = value.toUpperCase()
  if (/\b(?:8-K|6-K)\/[A-Z0-9]+\b/.test(upper)) return undefined
  const match = upper.match(/\b(8-K|6-K)\b/)
  return match?.[1] as SecForm | undefined
}

function normalizeTimestamp(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  }
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = new Date(value.trim())
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()
}

function firstText(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

function firstValue(...values: readonly unknown[]): unknown {
  for (const value of values) {
    if (value instanceof Date) return value
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

function firstDefinedText(block: string, names: readonly string[]): string | undefined {
  for (const name of names) {
    const text = extractElementText(block, name)
    if (text) return text
  }
  return undefined
}

function extractElementText(block: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const expression = new RegExp(
    `<\\s*(?:[\\w.-]+:)?${escapedName}\\b[^>]*>([\\s\\S]*?)<\\s*\\/\\s*(?:[\\w.-]+:)?${escapedName}\\s*>`,
    'i',
  )
  const match = block.match(expression)
  return match?.[1] ? decodeXmlText(match[1]) : undefined
}

function extractLink(block: string): string | undefined {
  const href = block.match(/<\s*(?:[\w.-]+:)?link\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>/i)
  if (href?.[2]) return decodeXmlText(href[2])
  return firstDefinedText(block, ['filingHREF', 'filingHref', 'filingUrl', 'documentUrl', 'link'])
}

function extractCategory(block: string): string | undefined {
  const term = block.match(/<\s*(?:[\w.-]+:)?category\b[^>]*\bterm\s*=\s*(["'])(.*?)\1[^>]*>/i)
  return term?.[2] ? decodeXmlText(term[2]) : firstDefinedText(block, ['category'])
}

function decodeXmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([\da-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .trim()
}

export function extractSecDocumentText(value: string): string {
  if (typeof value !== 'string') throw new SecSourceError('SEC_INVALID_RESPONSE', 'SEC 文档必须是文本')
  return decodeXmlText(value
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\s*(script|style|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function boundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim()
  return normalized !== '' && normalized.length <= maxLength ? normalized : undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidResponse(message: string): never {
  throw new SecSourceError('SEC_INVALID_RESPONSE', message)
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const normalized = value ?? fallback
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw new SecSourceError('SEC_INVALID_CONFIG', `${name} 必须是正整数`)
  }
  return normalized
}

function nonNegativeInteger(value: number | undefined, fallback: number, name: string): number {
  const normalized = value ?? fallback
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw new SecSourceError('SEC_INVALID_CONFIG', `${name} 必须是非负整数`)
  }
  return normalized
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get('content-length')
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    throw new SecSourceError('SEC_RESPONSE_TOO_LARGE', 'SEC 响应过大')
  }

  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new SecSourceError('SEC_RESPONSE_TOO_LARGE', 'SEC 响应过大')
    }
    return text
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const chunk = next.value
      total += chunk.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new SecSourceError('SEC_RESPONSE_TOO_LARGE', 'SEC 响应过大')
      }
      chunks.push(chunk)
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
