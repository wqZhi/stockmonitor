const ALPACA_PAPER_BASE_URL = 'https://paper-api.alpaca.markets'
const ALPACA_DATA_BASE_URL = 'https://data.alpaca.markets'
const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export type WheelOptionStrategy = 'CASH_SECURED_PUT' | 'COVERED_CALL'
export type WheelOptionType = 'put' | 'call'

export interface AlpacaWheelStatus {
  readonly configured: boolean
  readonly mode: 'PAPER'
  readonly provider: 'ALPACA'
  readonly tradingEnabled: false
  readonly marketDataFeed: 'indicative'
}

export interface AlpacaWheelAccount {
  readonly status: string
  readonly cashCents: number
  readonly buyingPowerCents: number
  readonly optionsBuyingPowerCents: number
  readonly positions: readonly AlpacaWheelPosition[]
}

export interface AlpacaWheelPosition {
  readonly symbol: string
  readonly assetClass: 'us_equity' | 'us_option'
  readonly qty: number
  readonly averageEntryPriceCents: number
  readonly marketValueCents: number
}

export interface AlpacaWheelOptionContract {
  readonly optionSymbol: string
  readonly type: WheelOptionType
  readonly size: number
  readonly feed: 'indicative'
  readonly strategy: WheelOptionStrategy
  readonly expirationDate: string
  readonly dte: number
  readonly strikePriceCents: number
  readonly bidCents: number
  readonly askCents: number
  readonly deltaBps: number
  readonly ivBps: number
  readonly quoteAt: string
}

export interface AlpacaWheelOptions {
  readonly symbol: string
  readonly underlyingPriceCents: number
  readonly marketDataAt: string
  readonly feed: 'indicative'
  readonly contracts: readonly AlpacaWheelOptionContract[]
}

export interface AlpacaWheelReaderApi {
  getStatus(): AlpacaWheelStatus
  getAccount(): Promise<AlpacaWheelAccount>
  getOptions(input: { symbol: string; strategy: WheelOptionStrategy; dteMin: number; dteMax: number }): Promise<AlpacaWheelOptions>
}

export type AlpacaWheelReaderErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_RESPONSE_TOO_LARGE'
  | 'PROVIDER_INVALID_RESPONSE'
  | 'PROVIDER_UNAVAILABLE'

export class AlpacaWheelReaderError extends Error {
  constructor(readonly code: AlpacaWheelReaderErrorCode, message: string) {
    super(message)
  }
}

interface AlpacaWheelReaderConfig {
  readonly keyId?: string
  readonly secretKey?: string
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly fetch?: typeof globalThis.fetch
}

interface ParsedContract {
  readonly symbol: string
  readonly underlyingSymbol: string
  readonly type: WheelOptionType
  readonly expirationDate: string
  readonly strikePriceCents: number
  readonly size: number
}

export class AlpacaWheelReader implements AlpacaWheelReaderApi {
  private readonly keyId?: string
  private readonly secretKey?: string
  private readonly timeoutMs: number
  private readonly maxResponseBytes: number
  private readonly fetchImplementation: typeof globalThis.fetch

  constructor(config: AlpacaWheelReaderConfig) {
    this.keyId = nonBlank(config.keyId)
    this.secretKey = nonBlank(config.secretKey)
    this.timeoutMs = positiveInteger(config.timeoutMs, DEFAULT_TIMEOUT_MS)
    this.maxResponseBytes = positiveInteger(config.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES)
    this.fetchImplementation = config.fetch ?? globalThis.fetch
  }

  getStatus(): AlpacaWheelStatus {
    return Object.freeze({
      configured: Boolean(this.keyId && this.secretKey),
      mode: 'PAPER',
      provider: 'ALPACA',
      tradingEnabled: false,
      marketDataFeed: 'indicative',
    })
  }

  async getAccount(): Promise<AlpacaWheelAccount> {
    this.getCredentials()
    const [rawAccount, rawPositions] = await Promise.all([
      this.requestJson(`${ALPACA_PAPER_BASE_URL}/v2/account`),
      this.requestJson(`${ALPACA_PAPER_BASE_URL}/v2/positions`),
    ])
    const account = plainObject(rawAccount)
    if (!account || typeof account.status !== 'string') invalidResponse()
    const positions = Array.isArray(rawPositions) ? rawPositions.map(parsePosition) : invalidResponse()
    return Object.freeze({
      status: account.status,
      cashCents: parseMoneyString(account.cash),
      buyingPowerCents: parseMoneyString(account.buying_power),
      optionsBuyingPowerCents: parseMoneyString(account.options_buying_power),
      positions: Object.freeze(positions),
    })
  }

  async getOptions(
    input: { symbol: string; strategy: WheelOptionStrategy; dteMin: number; dteMax: number },
    now = new Date(),
  ): Promise<AlpacaWheelOptions> {
    this.getCredentials()
    const optionType: WheelOptionType = input.strategy === 'CASH_SECURED_PUT' ? 'put' : 'call'
    const startDate = addMarketDays(now, input.dteMin)
    const endDate = addMarketDays(now, input.dteMax)
    const contractsUrl = new URL('/v2/options/contracts', ALPACA_PAPER_BASE_URL)
    contractsUrl.searchParams.set('underlying_symbols', input.symbol)
    contractsUrl.searchParams.set('status', 'active')
    contractsUrl.searchParams.set('type', optionType)
    contractsUrl.searchParams.set('expiration_date_gte', startDate)
    contractsUrl.searchParams.set('expiration_date_lte', endDate)
    contractsUrl.searchParams.set('limit', '10000')

    const underlyingUrl = new URL(`/v2/stocks/${input.symbol}/snapshot`, ALPACA_DATA_BASE_URL)
    underlyingUrl.searchParams.set('feed', 'iex')

    const rawContracts = await this.requestContractPages(contractsUrl)
    const parsedContracts = rawContracts
      .map(parseContract)
      .filter((contract) => contract.type === optionType && contract.underlyingSymbol === input.symbol)
      .filter((contract, index, all) => all.findIndex((candidate) => candidate.symbol === contract.symbol) === index)
    const snapshotUrls = chunk(parsedContracts.map((contract) => contract.symbol), 100).map((symbols) => {
      const url = new URL('/v1beta1/options/snapshots', ALPACA_DATA_BASE_URL)
      url.searchParams.set('symbols', symbols.join(','))
      url.searchParams.set('feed', 'indicative')
      url.searchParams.set('limit', '1000')
      return url
    })
    const [rawUnderlying, ...rawSnapshotPages] = await Promise.all([
      this.requestJson(underlyingUrl),
      ...snapshotUrls.map((url) => this.requestJson(url)),
    ])
    const underlyingPayload = plainObject(rawUnderlying)
    if (!underlyingPayload) invalidResponse()
    const snapshots = rawSnapshotPages.reduce<Record<string, unknown>>((combined, page) => {
      const payload = plainObject(page)
      const pageSnapshots = payload && plainObject(payload.snapshots)
      if (!pageSnapshots) invalidResponse()
      return Object.freeze({ ...combined, ...pageSnapshots })
    }, Object.freeze({}))
    const latestTrade = plainObject(underlyingPayload.latestTrade)
    if (!latestTrade) invalidResponse()
    const underlyingPriceCents = parseNumberMoney(latestTrade.p)
    const underlyingAt = parseTimestamp(latestTrade.t)
    const contracts = parsedContracts
      .flatMap((contract) => {
        const snapshot = plainObject(snapshots[contract.symbol])
        if (!snapshot) return []
        const joined = tryJoinContract(contract, snapshot, input.strategy, now)
        if (!joined) return []
        return joined.dte >= input.dteMin && joined.dte <= input.dteMax ? [joined] : []
      })
      .filter((contract, index, all) => all.findIndex((candidate) => candidate.optionSymbol === contract.optionSymbol) === index)
      .sort((left, right) => left.expirationDate.localeCompare(right.expirationDate) || left.strikePriceCents - right.strikePriceCents)
    const marketDataAt = [underlyingAt, ...contracts.map((contract) => contract.quoteAt)].sort().at(-1) ?? underlyingAt
    return Object.freeze({
      symbol: input.symbol,
      underlyingPriceCents,
      marketDataAt,
      feed: 'indicative',
      contracts: Object.freeze(contracts),
    })
  }

  private getCredentials(): Readonly<{ keyId: string; secretKey: string }> {
    if (!this.keyId || !this.secretKey) {
      throw new AlpacaWheelReaderError('PROVIDER_NOT_CONFIGURED', 'Alpaca Paper 只读连接尚未配置')
    }
    return Object.freeze({ keyId: this.keyId, secretKey: this.secretKey })
  }

  private async requestContractPages(baseUrl: URL): Promise<readonly unknown[]> {
    const records: unknown[] = []
    const seenTokens = new Set<string>()
    let pageToken: string | undefined
    for (let page = 0; page < 10; page += 1) {
      const url = new URL(baseUrl)
      if (pageToken) url.searchParams.set('page_token', pageToken)
      const payload = plainObject(await this.requestJson(url))
      if (!payload || !Array.isArray(payload.option_contracts)) invalidResponse()
      records.push(...payload.option_contracts)
      const nextToken = payload.next_page_token
      if (nextToken === null || nextToken === undefined || nextToken === '') return Object.freeze([...records])
      if (typeof nextToken !== 'string' || seenTokens.has(nextToken)) invalidResponse()
      seenTokens.add(nextToken)
      pageToken = nextToken
    }
    invalidResponse()
  }

  private async requestJson(url: URL | string): Promise<unknown> {
    const credentials = this.getCredentials()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImplementation(url, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: Object.freeze({
          Accept: 'application/json',
          'APCA-API-KEY-ID': credentials.keyId,
          'APCA-API-SECRET-KEY': credentials.secretKey,
        }),
      })
      if (!response.ok) throw new AlpacaWheelReaderError('PROVIDER_UNAVAILABLE', `Alpaca 只读请求失败（HTTP ${response.status}）`)
      return await readBoundedJson(response, this.maxResponseBytes)
    } catch (error) {
      if (error instanceof AlpacaWheelReaderError) throw error
      if ((error instanceof DOMException && error.name === 'AbortError') || controller.signal.aborted) {
        throw new AlpacaWheelReaderError('PROVIDER_TIMEOUT', 'Alpaca 只读请求超时')
      }
      throw new AlpacaWheelReaderError('PROVIDER_UNAVAILABLE', 'Alpaca 只读数据暂不可用')
    } finally {
      clearTimeout(timer)
    }
  }
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const rawLength = response.headers.get('content-length')
  if (rawLength && /^\d+$/.test(rawLength) && Number(rawLength) > maxBytes) {
    throw new AlpacaWheelReaderError('PROVIDER_RESPONSE_TOO_LARGE', 'Alpaca 响应超过安全上限')
  }
  const reader = response.body?.getReader()
  if (!reader) invalidResponse()
  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new AlpacaWheelReaderError('PROVIDER_RESPONSE_TOO_LARGE', 'Alpaca 响应超过安全上限')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
  } catch {
    invalidResponse()
  }
}

function parsePosition(value: unknown): AlpacaWheelPosition {
  const position = plainObject(value)
  if (!position || typeof position.symbol !== 'string'
    || (position.asset_class !== 'us_equity' && position.asset_class !== 'us_option')) invalidResponse()
  return Object.freeze({
    symbol: position.symbol,
    assetClass: position.asset_class,
    qty: parseDecimalNumber(position.qty),
    averageEntryPriceCents: parseMoneyString(position.avg_entry_price),
    marketValueCents: parseMoneyString(position.market_value),
  })
}

function parseContract(value: unknown): ParsedContract {
  const contract = plainObject(value)
  if (!contract || typeof contract.symbol !== 'string' || typeof contract.underlying_symbol !== 'string'
    || (contract.type !== 'put' && contract.type !== 'call') || contract.status !== 'active'
    || !/^[A-Z0-9]{1,6}\d{6}[CP]\d{8}$/.test(contract.symbol)
    || typeof contract.expiration_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(contract.expiration_date)) invalidResponse()
  return Object.freeze({
    symbol: contract.symbol,
    underlyingSymbol: contract.underlying_symbol,
    type: contract.type,
    expirationDate: contract.expiration_date,
    strikePriceCents: parseMoneyString(contract.strike_price),
    size: parsePositiveIntegerString(contract.size),
  })
}

function joinContract(
  contract: ParsedContract,
  rawSnapshot: Record<string, unknown>,
  strategy: WheelOptionStrategy,
  now: Date,
): AlpacaWheelOptionContract {
  const quote = plainObject(rawSnapshot.latestQuote)
  const greeks = plainObject(rawSnapshot.greeks)
  if (!quote || !greeks) invalidResponse()
  const quoteAt = parseTimestamp(quote.t)
  const dte = dateDistance(marketDate(now), contract.expirationDate)
  return Object.freeze({
    optionSymbol: contract.symbol,
    type: contract.type,
    size: contract.size,
    feed: 'indicative',
    strategy,
    expirationDate: contract.expirationDate,
    dte,
    strikePriceCents: contract.strikePriceCents,
    bidCents: parseNumberMoney(quote.bp),
    askCents: parseNumberMoney(quote.ap),
    deltaBps: parseRatioBps(greeks.delta, true),
    ivBps: parseRatioBps(rawSnapshot.impliedVolatility, false),
    quoteAt,
  })
}

function tryJoinContract(
  contract: ParsedContract,
  snapshot: Record<string, unknown>,
  strategy: WheelOptionStrategy,
  now: Date,
): AlpacaWheelOptionContract | undefined {
  try {
    return joinContract(contract, snapshot, strategy, now)
  } catch (error) {
    if (error instanceof AlpacaWheelReaderError && error.code === 'PROVIDER_INVALID_RESPONSE') return undefined
    throw error
  }
}

function parseMoneyString(value: unknown): number {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,8})?$/.test(value)) invalidResponse()
  const cents = Math.round(Number(value) * 100)
  if (!Number.isSafeInteger(cents)) invalidResponse()
  return cents
}

function parseNumberMoney(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalidResponse()
  const cents = Math.round(value * 100)
  if (!Number.isSafeInteger(cents)) invalidResponse()
  return cents
}

function parseDecimalNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,8})?$/.test(value)) invalidResponse()
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) invalidResponse()
  return parsed
}

function parsePositiveIntegerString(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) invalidResponse()
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) invalidResponse()
  return parsed
}

function parseRatioBps(value: unknown, signed: boolean): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (!signed && value < 0) || Math.abs(value) > 10) invalidResponse()
  const bps = Math.round(value * 10_000)
  if (!Number.isSafeInteger(bps)) invalidResponse()
  return bps
}

function parseTimestamp(value: unknown): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) invalidResponse()
  return value
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function invalidResponse(): never {
  throw new AlpacaWheelReaderError('PROVIDER_INVALID_RESPONSE', 'Alpaca 返回了无效数据')
}

function nonBlank(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim() === value && value.length > 0 ? value : undefined
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && (value as number) > 0 ? value as number : fallback
}

function chunk<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => Object.freeze(items.slice(index * size, (index + 1) * size)))
}

function marketDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? invalidResponse()
  return `${read('year')}-${read('month')}-${read('day')}`
}

function addMarketDays(date: Date, days: number): string {
  const result = new Date(`${marketDate(date)}T12:00:00.000Z`)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

function dateDistance(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000)
}
