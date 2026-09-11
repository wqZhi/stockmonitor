import type { CompanyFacts } from '../single-stock/financial-safety.ts'

/**
 * SEC XBRL company facts reader.
 *
 * One request returns every reported fact for one company, so the four survivability
 * readings cost a single round trip rather than one per concept. Same host, same
 * identifiable User-Agent and same courtesy rate limit as the existing filing adapter.
 */
const COMPANY_FACTS_HOST = 'data.sec.gov'
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 500
const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/

export type SecXbrlErrorCode =
  | 'SEC_USER_AGENT_REQUIRED'
  | 'NOT_FOUND'
  | 'REQUEST_FAILED'
  | 'RESPONSE_TOO_LARGE'
  | 'INVALID_RESPONSE'

export class SecXbrlError extends Error {
  constructor(readonly code: SecXbrlErrorCode, message: string) {
    super(message)
  }
}

/** SEC identifies callers by User-Agent and blocks anonymous traffic. */
export function assertSecUserAgent(value: string | undefined): string {
  if (typeof value !== 'string' || value.trim().length < 8 || /[\r\n]/.test(value) || !EMAIL_PATTERN.test(value)) {
    throw new SecXbrlError(
      'SEC_USER_AGENT_REQUIRED',
      'SEC User-Agent（SEC_USER_AGENT）必须包含应用名称和可联系的电子邮件地址',
    )
  }
  return value.trim()
}

export function companyFactsUrl(cik: string): URL {
  const digits = cik.replace(/\D/g, '')
  if (digits.length === 0 || digits.length > 10) throw new SecXbrlError('INVALID_RESPONSE', `CIK 无效：${cik}`)
  return new URL(`https://${COMPANY_FACTS_HOST}/api/xbrl/companyfacts/CIK${digits.padStart(10, '0')}.json`)
}

export interface SecXbrlConfig {
  readonly userAgent: string | undefined
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly minRequestIntervalMs?: number
  readonly fetch?: typeof globalThis.fetch
}

export class SecXbrlProvider {
  private readonly userAgent: string
  private readonly timeoutMs: number
  private readonly maxResponseBytes: number
  private readonly minRequestIntervalMs: number
  private readonly fetchImpl: typeof globalThis.fetch
  private nextRequestAt = 0
  private rateLimitTail: Promise<void> = Promise.resolve()

  constructor(config: SecXbrlConfig) {
    this.userAgent = assertSecUserAgent(config.userAgent)
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxResponseBytes = config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
    this.minRequestIntervalMs = config.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS
    this.fetchImpl = config.fetch ?? globalThis.fetch
  }

  async getCompanyFacts(cik: string): Promise<CompanyFacts> {
    const url = companyFactsUrl(cik)
    await this.waitForRateLimit()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
      })
      // A company with no XBRL facts returns 404; that is an absent filing, not an outage.
      if (response.status === 404) throw new SecXbrlError('NOT_FOUND', `SEC 没有该 CIK 的 XBRL 数据：${cik}`)
      if (!response.ok) throw new SecXbrlError('REQUEST_FAILED', `SEC 返回 HTTP ${response.status}`)

      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > this.maxResponseBytes) {
        throw new SecXbrlError('RESPONSE_TOO_LARGE', 'SEC companyfacts 响应超出大小上限')
      }
      const text = await response.text()
      if (text.length > this.maxResponseBytes) {
        throw new SecXbrlError('RESPONSE_TOO_LARGE', 'SEC companyfacts 响应超出大小上限')
      }
      const parsed = JSON.parse(text) as unknown
      if (typeof parsed !== 'object' || parsed === null) {
        throw new SecXbrlError('INVALID_RESPONSE', 'SEC companyfacts 响应不是对象')
      }
      return parsed as CompanyFacts
    } catch (error) {
      if (error instanceof SecXbrlError) throw error
      throw new SecXbrlError('REQUEST_FAILED', error instanceof Error ? error.message : String(error))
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
