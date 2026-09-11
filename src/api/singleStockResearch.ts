import { normalizeMarketSymbol, type MarketSymbol } from '../types'

export type SingleStockResearchRegime =
  | 'UPTREND'
  | 'DOWNTREND'
  | 'RANGE_BOUND'
  | 'HIGH_VOL_RISK_OFF'
  | 'LOW_VOL_CROWDED'
  | 'EVENT_WINDOW'
  | 'UNCERTAIN'

export type SingleStockResearchHorizon = '5d' | '20d'
export type SingleStockSensitivityCohort = 'RS_NON_NEGATIVE' | 'RS_GE_5' | 'RV_GE_1' | 'RV_GE_1_2'

export interface SingleStockResearchOutcome {
  readonly resolvedAt: string
  readonly resolvedSessionDate: string
  readonly stockReturnPct: number
  readonly spyReturnPct: number
  readonly excessReturnPct: number
}

export interface SingleStockResearchStats {
  readonly meanStockReturnPct: number
  readonly medianStockReturnPct: number
  readonly positiveReturnRatePct: number
  readonly meanSpyReturnPct: number
  readonly meanExcessReturnPct: number
}

interface ResearchSummaryBase {
  readonly horizon: SingleStockResearchHorizon
  readonly sampleCount: number
}

export type ResearchSummary = ResearchSummaryBase & (
  | { readonly displayStatus: 'RESEARCHING'; readonly stats?: never }
  | { readonly displayStatus: 'DESCRIPTIVE'; readonly stats: SingleStockResearchStats }
)

export type RegimeResearchSummary = ResearchSummary & { readonly regime: SingleStockResearchRegime }
export type SensitivityResearchSummary = ResearchSummary & {
  readonly cohort: SingleStockSensitivityCohort
  readonly label: string
}

export interface SingleStockResearch {
  readonly symbol: MarketSymbol
  readonly researchStatus: 'RESEARCHING'
  readonly ruleValidationStatus: 'UNVALIDATED'
  readonly ruleVersion: string
  readonly methodVersion: 'close-to-close-adjusted-v1'
  readonly coverage: {
    readonly observations: number
    readonly matured5d: number
    readonly matured20d: number
    readonly pending5d: number
    readonly pending20d: number
    readonly firstAt: string | null
    readonly lastAt: string | null
  }
  readonly latestObservations: readonly {
    readonly id: number
    readonly observedSessionDate: string
    readonly observedAt: string
    readonly marketDataAt: string
    readonly metrics: {
      readonly stockClose: number
      readonly spyClose: number
      readonly return20dPct: number
      readonly relativeVolume20d: number
      readonly realizedVolatility20dPct: number
      readonly spyReturn20dPct: number
      readonly relativeStrength20dPct: number
    }
    readonly regime: { readonly name: SingleStockResearchRegime; readonly confidence: 'LOW' | 'MEDIUM' | 'HIGH' }
    readonly outcomes: Readonly<Record<SingleStockResearchHorizon, SingleStockResearchOutcome | null>>
  }[]
  readonly summaries: {
    readonly horizons: readonly ResearchSummary[]
    readonly regimes: readonly RegimeResearchSummary[]
    readonly sensitivity: readonly SensitivityResearchSummary[]
  }
}

interface ApiFailure { readonly success: false; readonly error: { readonly code: string; readonly message: string } }
interface ApiSuccess<T> { readonly success: true; readonly data: T }

const regimes = new Set<SingleStockResearchRegime>([
  'UPTREND', 'DOWNTREND', 'RANGE_BOUND', 'HIGH_VOL_RISK_OFF', 'LOW_VOL_CROWDED', 'EVENT_WINDOW', 'UNCERTAIN',
])
const horizons = new Set<SingleStockResearchHorizon>(['5d', '20d'])
const cohorts = new Set<SingleStockSensitivityCohort>(['RS_NON_NEGATIVE', 'RS_GE_5', 'RV_GE_1', 'RV_GE_1_2'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value)
  return actual.length === keys.length && actual.every((key) => keys.includes(key))
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))
}

function isSessionDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const timestamp = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

function parseStats(value: unknown): value is SingleStockResearchStats {
  if (!isRecord(value) || !hasExactKeys(value, ['meanStockReturnPct', 'medianStockReturnPct', 'positiveReturnRatePct', 'meanSpyReturnPct', 'meanExcessReturnPct'])) return false
  const positiveRate = value.positiveReturnRatePct
  return Object.values(value).every(isFiniteNumber)
    && isFiniteNumber(positiveRate) && positiveRate >= 0 && positiveRate <= 100
}

function parseSummary(value: unknown, extraKeys: readonly string[]): value is ResearchSummary {
  if (!isRecord(value) || !horizons.has(value.horizon as SingleStockResearchHorizon) || !isCount(value.sampleCount)) return false
  if (value.displayStatus === 'RESEARCHING') return hasExactKeys(value, [...extraKeys, 'horizon', 'sampleCount', 'displayStatus'])
  return value.displayStatus === 'DESCRIPTIVE' && value.sampleCount >= 20
    && hasExactKeys(value, [...extraKeys, 'horizon', 'sampleCount', 'displayStatus', 'stats'])
    && parseStats(value.stats)
}

function parseOutcome(value: unknown): value is SingleStockResearchOutcome {
  return isRecord(value)
    && hasExactKeys(value, ['resolvedAt', 'resolvedSessionDate', 'stockReturnPct', 'spyReturnPct', 'excessReturnPct'])
    && isTimestamp(value.resolvedAt) && isSessionDate(value.resolvedSessionDate)
    && isFiniteNumber(value.stockReturnPct) && isFiniteNumber(value.spyReturnPct) && isFiniteNumber(value.excessReturnPct)
}

function parseObservation(value: unknown) {
  if (!isRecord(value) || !hasExactKeys(value, ['id', 'observedSessionDate', 'observedAt', 'marketDataAt', 'metrics', 'regime', 'outcomes'])
    || !isCount(value.id) || !isSessionDate(value.observedSessionDate) || !isTimestamp(value.observedAt) || !isTimestamp(value.marketDataAt)) return false
  const metrics = value.metrics
  const regime = value.regime
  const outcomes = value.outcomes
  if (!isRecord(metrics)) return false
  const stockClose = metrics.stockClose
  const spyClose = metrics.spyClose
  const relativeVolume = metrics.relativeVolume20d
  const volatility = metrics.realizedVolatility20dPct
  return hasExactKeys(metrics, ['stockClose', 'spyClose', 'return20dPct', 'relativeVolume20d', 'realizedVolatility20dPct', 'spyReturn20dPct', 'relativeStrength20dPct'])
    && Object.values(metrics).every(isFiniteNumber)
    && isFiniteNumber(stockClose) && stockClose > 0 && isFiniteNumber(spyClose) && spyClose > 0
    && isFiniteNumber(relativeVolume) && relativeVolume >= 0 && isFiniteNumber(volatility) && volatility >= 0
    && isRecord(regime) && hasExactKeys(regime, ['name', 'confidence'])
    && regimes.has(regime.name as SingleStockResearchRegime) && ['LOW', 'MEDIUM', 'HIGH'].includes(String(regime.confidence))
    && isRecord(outcomes) && hasExactKeys(outcomes, ['5d', '20d'])
    && (outcomes['5d'] === null || parseOutcome(outcomes['5d']))
    && (outcomes['20d'] === null || parseOutcome(outcomes['20d']))
}

function parseSingleStockResearch(value: unknown, requestedSymbol: MarketSymbol): SingleStockResearch | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ['symbol', 'researchStatus', 'ruleValidationStatus', 'ruleVersion', 'methodVersion', 'coverage', 'latestObservations', 'summaries'])
    || value.symbol !== requestedSymbol || value.researchStatus !== 'RESEARCHING' || value.ruleValidationStatus !== 'UNVALIDATED'
    || typeof value.ruleVersion !== 'string' || value.ruleVersion.length === 0 || value.methodVersion !== 'close-to-close-adjusted-v1') return undefined
  const coverage = value.coverage
  if (!isRecord(coverage) || !hasExactKeys(coverage, ['observations', 'matured5d', 'matured20d', 'pending5d', 'pending20d', 'firstAt', 'lastAt'])
    || !isCount(coverage.observations) || !isCount(coverage.matured5d) || !isCount(coverage.matured20d)
    || !isCount(coverage.pending5d) || !isCount(coverage.pending20d)
    || coverage.matured5d + coverage.pending5d !== coverage.observations
    || coverage.matured20d + coverage.pending20d !== coverage.observations
    || !(coverage.firstAt === null || isTimestamp(coverage.firstAt)) || !(coverage.lastAt === null || isTimestamp(coverage.lastAt))) return undefined
  if (!Array.isArray(value.latestObservations) || !value.latestObservations.every(parseObservation)) return undefined
  const summaries = value.summaries
  if (!isRecord(summaries) || !hasExactKeys(summaries, ['horizons', 'regimes', 'sensitivity'])
    || !Array.isArray(summaries.horizons) || !summaries.horizons.every((entry) => parseSummary(entry, []))
    || !Array.isArray(summaries.regimes) || !summaries.regimes.every((entry) => isRecord(entry) && regimes.has(entry.regime as SingleStockResearchRegime) && parseSummary(entry, ['regime']))
    || !Array.isArray(summaries.sensitivity) || !summaries.sensitivity.every((entry) => isRecord(entry) && cohorts.has(entry.cohort as SingleStockSensitivityCohort) && typeof entry.label === 'string' && entry.label.length > 0 && parseSummary(entry, ['cohort', 'label']))) return undefined
  return value as unknown as SingleStockResearch
}

export class SingleStockResearchRequestError extends Error {
  readonly status?: number
  readonly code: string

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'SingleStockResearchRequestError'
    this.status = options.status
    this.code = options.code ?? 'SINGLE_STOCK_RESEARCH_REQUEST_FAILED'
  }
}

async function requestJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  let response: Response
  try {
    response = await fetcher(url, { headers: { Accept: 'application/json' } })
  } catch (error) {
    throw new SingleStockResearchRequestError(error instanceof Error ? error.message : '无法连接单股研究服务')
  }
  let payload: ApiSuccess<unknown> | ApiFailure
  try {
    payload = await response.json() as ApiSuccess<unknown> | ApiFailure
  } catch {
    throw new SingleStockResearchRequestError(`单股研究服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!isRecord(payload) || typeof payload.success !== 'boolean') {
    throw new SingleStockResearchRequestError(`单股研究服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }
  if (!response.ok || !payload.success) {
    const failure = payload.success ? undefined : payload.error
    throw new SingleStockResearchRequestError(failure?.message ?? `单股研究服务响应异常（HTTP ${response.status}）`, { status: response.status, code: failure?.code })
  }
  return payload.data
}

export async function requestSingleStockResearch(value: string, fetcher: typeof fetch = fetch): Promise<SingleStockResearch> {
  const symbol = normalizeMarketSymbol(value)
  const data = await requestJson(`/api/single-stock-research/${encodeURIComponent(symbol)}`, fetcher)
  const parsed = parseSingleStockResearch(data, symbol)
  if (!parsed) throw new SingleStockResearchRequestError('单股研究服务返回无效数据')
  return parsed
}
