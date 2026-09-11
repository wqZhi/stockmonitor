import { createHash } from 'node:crypto'
import type { DashboardApiResponse } from '../../src/api/dashboard.ts'
import { sectors } from '../../src/data/dashboard.ts'
import type { AssetSnapshot, DetailRow, LeverageRiskCard, LeverageSymbol, PulseMetric } from '../../src/data/dashboard.ts'
import type { QuickViewCopy } from '../../src/data/quickDashboard.ts'
import { deriveSignal } from '../../src/lib/signal.ts'
import { CORE_ASSET_IDS, type CoreAssetId, type SectorId, type SectorVote } from '../../src/types.ts'
import { loadEventCalendar } from '../config/eventCalendar.ts'
import { loadRuleConfig, type RuleConfig } from '../config/rules.ts'
import { sectorEtfSymbols } from '../config/sectorMap.ts'
import { getSignalDatabase } from '../db/database.ts'
import {
  countActionableSignals,
  getLatestSignalState,
  getRuleCohortStartedAt,
  listBuyChartSignals,
  listSignalHistory,
  recordSignalTransition,
  resolvePendingOutcomes,
} from '../db/signal-log.ts'
import { recordFearGreedReading } from '../db/market-background-log.ts'
import {
  getLatestCompletedSchedulerShadowState,
  getLatestShadowState,
  recordShadowEvaluation,
} from '../db/shadow-log.ts'
import { findNearbyEvent } from './events.ts'
import { classifyRegime } from './regime.ts'
import {
  averageVolume,
  calculateRsi,
  calculateSessionVwap,
  drawdown,
  freshnessState,
  intradaySessionHighDrawdown,
  percentReturn,
  realizedVolatilityPercent,
  round,
  trackingDeviation,
} from './metrics.ts'
import { marketSession } from './session.ts'
import {
  applyCooldown,
  evaluateConfirmationConditions,
  requiredConfirmationCount,
  resolveStage,
  type ConfirmationConditionId,
  type RawSignal,
  type ResolvedSignal,
  type StageContext,
} from './signal-state.ts'
import { ASSET_PROFILE_REGISTRY } from './assetProfiles.ts'
import { computeCoverage } from './coverage.ts'
import { assessDataPointQuality, summarizeAssetDataQuality, type AssetDataQualitySummary } from './dataQuality.ts'
import { createShadowErrorDiagnostic, createShadowSignalDiagnostic, type ShadowSignalDiagnostic } from './shadowSignal.ts'
import { AlpacaProvider } from '../providers/alpaca.ts'
import { CnnFearGreedProvider, type FearGreedReading } from '../providers/cnn-fear-greed.ts'
import { FredProvider, type FredReading } from '../providers/fred.ts'
import type { IndexReading } from '../providers/massive.ts'
import { MassiveProvider } from '../providers/massive.ts'
import type { BarsBySymbol, MarketBar, ProviderResult, ProviderStatus } from '../providers/types.ts'
import { findPriceLevels } from './price-levels.ts'
import { buildMarketVerdict } from './market-verdict.ts'
import { buildChartRanges, selectLatestRegularSession } from './dashboard-charts.ts'
import { buildContributionComparison } from './contribution-comparison.ts'
import { getNyseTradingDay } from './nyse-calendar.ts'

const CORE_ASSETS = CORE_ASSET_IDS
const SUPPORT_ASSETS = ['IWM', 'RSP', 'HYG', 'LQD', 'TLT', 'UUP', 'GLD', 'XLK', 'XLU', 'XLY', 'XLP'] as const
const LEVERAGE_ASSETS = ['TQQQ', 'SQQQ', 'SOXL', 'SOXS'] as const
const LEVERAGE_BINDING: Record<LeverageSymbol, { underlying: CoreAssetId; targetMultiple: number }> = {
  TQQQ: { underlying: 'QQQ', targetMultiple: 3 },
  SQQQ: { underlying: 'QQQ', targetMultiple: -3 },
  SOXL: { underlying: 'SMH', targetMultiple: 3 },
  SOXS: { underlying: 'SMH', targetMultiple: -3 },
}
// Sector ETFs power the drawdown decomposition for watchlist symbols. They ride the
// same multi-symbol daily request, so adding them costs no extra round trip.
const SECTOR_ETFS = sectorEtfSymbols()
const ALL_SYMBOLS = [...new Set<string>([...CORE_ASSETS, ...SUPPORT_ASSETS, ...LEVERAGE_ASSETS, ...SECTOR_ETFS])]
export interface AssetMetrics {
  symbol: CoreAssetId
  price: number
  change?: number
  timestamp: string
  rsi6?: number
  return5?: number
  drawdown25?: number
  drawdown252?: number
  realizedVolatility?: number
  sessionVwap?: number
  vwapDistance?: number
}

export interface SharedMarketMetrics {
  readonly iwmSpy: number | undefined
  readonly rspSpy: number | undefined
  readonly smhQqq: number | undefined
  readonly xlyXlp: number | undefined
  readonly hygLqd: number | undefined
  readonly tltReturn: number | undefined
  readonly uupReturn: number | undefined
}

export interface CoreMarketEvaluation {
  readonly asset: AssetSnapshot
  readonly diagnostic: ShadowSignalDiagnostic
  readonly inputTimestamp: string
}

export interface CoreMarketEvaluationBatch {
  readonly metrics: Readonly<Record<CoreAssetId, AssetMetrics>>
  readonly indices: Readonly<Partial<Record<'VIX' | 'VXN', IndexReading>>>
  readonly shared: SharedMarketMetrics
  readonly evaluations: readonly CoreMarketEvaluation[]
  readonly inputWatermark: string
}

interface ServiceConfig {
  alpacaKeyId?: string
  alpacaSecretKey?: string
  massiveApiKey?: string
  fredApiKey?: string
}

export class CoreDataUnavailableError extends Error {
  constructor(readonly providers: readonly ProviderStatus[]) {
    super('Alpaca 核心行情暂不可用')
  }
}

export async function buildDashboard(config: ServiceConfig, now = new Date()): Promise<DashboardApiResponse> {
  const rules = loadRuleConfig()
  const db = getSignalDatabase()
  const cohortStartedAt = getRuleCohortStartedAt(db, rules.ruleVersion)
  const delayedEnd = new Date(now.getTime() - 16 * 60_000)
  const intradayStart = new Date(delayedEnd.getTime() - 10 * 24 * 60 * 60_000)
  const dailyStart = resolveDailyHistoryStart(delayedEnd, cohortStartedAt)
  const indexStart = new Date(delayedEnd.getTime() - 14 * 24 * 60 * 60_000)

  const alpaca = new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey })
  const massive = new MassiveProvider(config.massiveApiKey)
  const fred = new FredProvider(config.fredApiKey)
  const cnn = new CnnFearGreedProvider()

  const [dailyResult, intradayResult, indexResult, fredResult, fredIndexResult, fearGreedResult] = await Promise.all([
    alpaca.getBars(ALL_SYMBOLS, '1Day', dailyStart, delayedEnd),
    alpaca.getBars([...CORE_ASSETS, ...LEVERAGE_ASSETS], '5Min', intradayStart, delayedEnd),
    massive.getVolatilityIndices(indexStart, delayedEnd),
    fred.getTenYearYield(),
    fred.getVolatilityIndices(),
    cnn.getFearGreedIndex(),
  ])

  const providers = mergeProviderStatuses([
    dailyResult.status,
    intradayResult.status,
    indexResult.status,
    fredResult.status,
    fredIndexResult.status,
    fearGreedResult.status,
  ])
  if (!dailyResult.data || !intradayResult.data) throw new CoreDataUnavailableError(providers)

  const selectedIndices = resolveVolatilityIndices(indexResult, fredIndexResult, now)
  const sourcedIndices = selectedIndices.map((reading): IndexReading => ({
    ...reading,
    provider: indexResult.status.ok && indexResult.data?.includes(reading) ? 'massive' : 'fred',
  }))
  const session = marketSession(now)
  const { metrics, indices, shared, evaluations } = evaluateCoreMarketBatch({
    daily: dailyResult.data,
    intraday: intradayResult.data,
    indexReadings: sourcedIndices,
    rules,
    db,
    now,
  })
  const assets = evaluations.map((evaluation) => evaluation.asset)
  const shadowDiagnostics = Object.fromEntries(evaluations.map((evaluation) => [
    evaluation.asset.id,
    evaluation.diagnostic,
  ])) as Record<CoreAssetId, ShadowSignalDiagnostic>

  // SPY only: for SMH the rotation vote is SMH/QQQ, which is not a market reading.
  const marketVerdict = buildMarketVerdict(
    assets.find((asset) => asset.id === 'SPY')?.votes ?? [],
    new Map(sectors.map((sector) => [sector.id, sector.label])),
    rules.stage,
  )

  const quickViews = Object.fromEntries(assets.map((asset) => [
    asset.id,
    buildQuickView(asset, metrics[asset.id], indices, shared, rules, now),
  ])) as Record<CoreAssetId, QuickViewCopy>

  for (const evaluation of evaluations) {
    const asset = evaluation.asset
    const evidence = deriveSignal(asset.votes, rules.stage)
    recordSignalTransition(db, {
      asset: asset.id,
      loggedAt: now.toISOString(),
      marketDataAt: evaluation.inputTimestamp,
      marketSession: session,
      direction: asset.direction,
      stage: asset.stage,
      buyEvidence: evidence.buyEvidence,
      sellEvidence: evidence.sellEvidence,
      price: metrics[asset.id].price,
      ruleVersion: rules.ruleVersion,
      votes: asset.votes,
    })
    try {
      recordShadowEvaluation(db, {
        asset: asset.id,
        evaluatedAt: now.toISOString(),
        ruleVersion: rules.ruleVersion,
        diagnostic: shadowDiagnostics[asset.id],
      })
    } catch (error) {
      console.error(`Shadow evaluation persistence failed for ${asset.id}`, error)
    }
  }
  resolvePendingOutcomes(db, dailyResult.data ?? {}, now, delayedEnd)
  // Best effort: Fear & Greed publishes only the current value, so an unrecorded day is
  // gone permanently. Still excluded from voting — this preserves the series, nothing more.
  recordFearGreedReading(db, fearGreedResult.data, now)

  const charts = CORE_ASSETS.reduce<DashboardApiResponse['charts']>((result, symbol) => ({
    ...result,
    [symbol]: buildChartRanges(dailyResult.data?.[symbol] ?? [], intradayResult.data?.[symbol] ?? [], delayedEnd),
  }), {
    SPY: buildChartRanges([], [], delayedEnd),
    QQQ: buildChartRanges([], [], delayedEnd),
    SMH: buildChartRanges([], [], delayedEnd),
  })
  const comparisonHistoryStarts = CORE_ASSETS
    .map((symbol) => dailyResult.data?.[symbol]?.[0]?.timestamp)
    .filter((timestamp): timestamp is string => timestamp !== undefined)
  const chartSignalSince = comparisonHistoryStarts.length > 0
    ? new Date(Math.min(...comparisonHistoryStarts.map((timestamp) => new Date(timestamp).getTime()))).toISOString()
    : new Date(now.getTime() - 430 * 24 * 60 * 60_000).toISOString()
  const buyChartSignals = listBuyChartSignals(db, chartSignalSince)
  const chartSignals = CORE_ASSETS.reduce<DashboardApiResponse['chartSignals']>((result, symbol) => ({
    ...result,
    [symbol]: buyChartSignals.filter(({ asset }) => asset === symbol),
  }), { SPY: [], QQQ: [], SMH: [] })
  const contributionComparison = CORE_ASSETS.reduce<DashboardApiResponse['contributionComparison']>((result, symbol) => ({
    ...result,
    [symbol]: buildContributionComparison({
      asset: symbol,
      ruleVersion: rules.ruleVersion,
      cohortStartedAt,
      signals: chartSignals[symbol],
      dailyBars: dailyResult.data?.[symbol] ?? [],
      asOf: delayedEnd,
    }),
  }), {
    SPY: buildContributionComparison({ asset: 'SPY', ruleVersion: rules.ruleVersion, cohortStartedAt, signals: [], dailyBars: [], asOf: delayedEnd }),
    QQQ: buildContributionComparison({ asset: 'QQQ', ruleVersion: rules.ruleVersion, cohortStartedAt, signals: [], dailyBars: [], asOf: delayedEnd }),
    SMH: buildContributionComparison({ asset: 'SMH', ruleVersion: rules.ruleVersion, cohortStartedAt, signals: [], dailyBars: [], asOf: delayedEnd }),
  })

  return {
    success: true,
    meta: {
      status: providers.every((provider) => provider.ok) ? 'live' : 'partial',
      generatedAt: now.toISOString(),
      stageThresholds: { watchSectors: rules.stage.watchSectors, setupSectors: rules.stage.setupSectors },
      delayedByMinutes: 15,
      marketSession: session,
      providers,
    },
    assets,
    marketVerdict,
    pulseMetrics: buildPulseMetrics(indices, fredResult.data, shared, metrics, now, fearGreedResult.data),
    quickViews,
    detailsByAsset: Object.fromEntries(CORE_ASSETS.map((symbol) => [
      symbol,
      buildDetails(metrics[symbol], indices, shared, rules, now, fearGreedResult.data),
    ])) as DashboardApiResponse['detailsByAsset'],
    detailsBySector: buildDetails(metrics.QQQ, indices, shared, rules, now, fearGreedResult.data),
    charts,
    chartSignals,
    contributionComparison,
    signalLog: listSignalHistory(db, 100),
    leverageRisk: buildLeverageRisk(metrics, dailyResult.data ?? {}, intradayResult.data ?? {}),
    shadowDiagnostics,
  }
}

export function evaluateCoreMarketBatch(input: {
  readonly daily: BarsBySymbol
  readonly intraday: BarsBySymbol
  readonly indexReadings: readonly IndexReading[]
  readonly rules: RuleConfig
  readonly db: ReturnType<typeof getSignalDatabase>
  readonly now: Date
  readonly shadowHistorySource?: 'ALL' | 'SCHEDULER'
}): CoreMarketEvaluationBatch {
  const metrics = Object.fromEntries(CORE_ASSETS.map((symbol) => [
    symbol,
    calculateAssetMetrics(symbol, input.daily, input.intraday, input.now),
  ])) as Record<CoreAssetId, AssetMetrics>
  const indices = Object.fromEntries(input.indexReadings.map((reading) => [
    reading.symbol,
    reading,
  ])) as Partial<Record<'VIX' | 'VXN', IndexReading>>
  const shared = calculateSharedMetrics(input.daily, input.now)
  const regime = classifyRegime({
    basedOn: 'SPY',
    closes: completedDailyBars(input.daily.SPY ?? [], input.now).map((bar) => bar.close),
    nearbyEventDaysAway: findNearbyEvent(loadEventCalendar().events, input.now)?.daysAway,
  })
  const evaluations = CORE_ASSETS.map((symbol): CoreMarketEvaluation => {
    const metric = metrics[symbol]
    const votes = buildVotes(metric, indices, shared, input.rules, input.now)
    const raw = deriveSignal(votes, input.rules.stage)
    const previous = getLatestSignalState(input.db, symbol, input.rules.ruleVersion)
    const isFresh = !input.rules.freshness.enforceGating
      || freshnessState(metric.timestamp, input.rules.freshness.maxDelayMinutes, input.now) === 'fresh'
    const stageContext: StageContext = {
      isFresh,
      vwapDistance: metric.vwapDistance,
      marketDataAt: metric.timestamp,
      regime,
      volatilityVote: findVote(votes, 'volatility'),
      rotationVote: findVote(votes, 'rotation'),
      breadthVote: findVote(votes, 'breadth'),
    }
    const resolved = resolveStage(raw, previous, stageContext, input.rules)
    const finalSignal = applyCooldown(resolved, previous, input.rules.cooldownMinutes, input.now)
    const dataQuality = buildAssetDataQuality(
      symbol,
      metric,
      indices,
      shared,
      input.daily,
      input.rules,
      input.now,
    )
    const diagnostic = evaluateShadowSignal({
      symbol,
      raw,
      legacy: finalSignal,
      stageContext,
      dataQuality,
      db: input.db,
      rules: input.rules,
      now: input.now,
      shadowHistorySource: input.shadowHistorySource ?? 'ALL',
      votes,
    })
    const confirmationChecks = evaluateConfirmationConditions(raw.direction, stageContext, previous)
    const confirmations = finalSignal.stage === 'SETUP' || finalSignal.stage === 'CONFIRMED'
      ? confirmationChecks.filter(({ met }) => met).length
      : 0
    const confirmationsRequired = requiredConfirmationCount(
      raw.direction,
      stageContext,
      input.rules,
      confirmationChecks.length,
    )
    return {
      asset: buildAssetSnapshot(
        metric,
        votes,
        finalSignal,
        confirmations,
        confirmationsRequired,
        confirmationChecks,
        completedDailyBars(input.daily[symbol] ?? [], input.now),
      ),
      diagnostic,
      inputTimestamp: metric.timestamp,
    }
  })
  return {
    metrics,
    indices,
    shared,
    evaluations,
    inputWatermark: buildInputWatermark(input.daily, input.intraday, input.indexReadings),
  }
}

function buildLeverageRisk(
  metrics: Record<CoreAssetId, AssetMetrics>,
  daily: BarsBySymbol,
  intraday: BarsBySymbol,
): Record<CoreAssetId, readonly LeverageRiskCard[]> {
  const bySymbol = LEVERAGE_ASSETS.reduce<Partial<Record<LeverageSymbol, LeverageRiskCard>>>((cards, symbol) => {
    const card = buildLeverageCard(symbol, metrics, daily, intraday)
    if (card) cards[symbol] = card
    return cards
  }, {})

  return CORE_ASSETS.reduce<Record<CoreAssetId, readonly LeverageRiskCard[]>>((byAsset, asset) => ({
    ...byAsset,
    [asset]: LEVERAGE_ASSETS
      .filter((symbol) => LEVERAGE_BINDING[symbol].underlying === asset)
      .map((symbol) => bySymbol[symbol])
      .filter((card): card is LeverageRiskCard => Boolean(card)),
  }), { SPY: [], QQQ: [], SMH: [] })
}

export function buildLeverageCard(
  symbol: LeverageSymbol,
  metrics: Record<CoreAssetId, AssetMetrics>,
  daily: BarsBySymbol,
  intraday: BarsBySymbol,
): LeverageRiskCard | undefined {
  const dailyBars = daily[symbol] ?? []
  const intradayBars = intraday[symbol] ?? []
  const sessionBars = selectLatestRegularSession(intradayBars)
  const latest = sessionBars.at(-1)
  if (!latest) return undefined

  const { underlying, targetMultiple } = LEVERAGE_BINDING[symbol]
  const dailyReturn = changeSincePreviousSession(latest, dailyBars)
  const sessionVolume = sessionBars.reduce((sum, bar) => sum + bar.volume, 0)
  const baselineVolume = averageVolume(dailyBars, 20)

  const relativeVolume = baselineVolume && sessionBars.length > 0 ? round(sessionVolume / baselineVolume) : undefined
  const intradayDrawdown = intradaySessionHighDrawdown(sessionBars)
  const trackingDeviationPct = trackingDeviation(dailyReturn, metrics[underlying]?.change, targetMultiple)
  const change = dailyReturn

  return {
    symbol,
    underlying,
    targetMultiple,
    price: formatPrice(latest.close),
    change: formatPercentOptional(change),
    changeDirection: (change ?? 0) >= 0 ? 'up' : 'down',
    relativeVolume,
    intradayDrawdown,
    trackingDeviationPct,
    riskNote: leverageRiskNote(relativeVolume, trackingDeviationPct),
    updated: formatEasternTime(latest.timestamp),
  }
}

function leverageRiskNote(relativeVolume: number | undefined, trackingDeviationPct: number | undefined): string {
  const notes: string[] = []
  if (relativeVolume !== undefined && relativeVolume < 0.5) notes.push('成交量明显低于均值，价差可能扩大')
  if (trackingDeviationPct !== undefined && Math.abs(trackingDeviationPct) >= 1) notes.push('当日跟踪偏差偏大')
  return notes.length > 0 ? notes.join('；') : '当前无异常执行风险提示'
}

function findVote(votes: readonly SectorVote[], sector: SectorId): SectorVote {
  return votes.find((vote) => vote.sector === sector) ?? { sector, direction: 'NEUTRAL', strength: 'NORMAL', label: '' }
}

export function calculateAssetMetrics(
  symbol: CoreAssetId,
  daily: BarsBySymbol,
  intraday: BarsBySymbol,
  now = new Date(),
): AssetMetrics {
  const dailyBars = completedDailyBars(daily[symbol] ?? [], now)
  const intradayBars = intraday[symbol] ?? []
  const latestSessionBars = selectLatestRegularSession(intradayBars)
  const latest = latestSessionBars.at(-1)
  if (!latest) throw new Error(`${symbol} 没有可用的 5 分钟常规时段行情`)
  const closes = dailyBars.map((bar) => bar.close)
  const sessionVwap = calculateSessionVwap(latestSessionBars)

  return {
    symbol,
    price: latest.close,
    change: changeSincePreviousSession(latest, dailyBars),
    timestamp: latest.timestamp,
    rsi6: calculateRsi(closes, 6),
    return5: percentReturn(closes, 5),
    drawdown25: drawdown(closes, 25),
    drawdown252: drawdown(closes, 252),
    realizedVolatility: realizedVolatilityPercent(closes),
    sessionVwap,
    vwapDistance: sessionVwap ? round(((latest.close / sessionVwap) - 1) * 100) : undefined,
  }
}

function changeSincePreviousSession(latest: MarketBar, dailyBars: readonly MarketBar[]): number | undefined {
  const latestTradingDate = newYorkDate(latest.timestamp)
  const previousClose = [...dailyBars]
    .filter((bar) => newYorkDate(bar.timestamp) < latestTradingDate)
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
    .at(-1)?.close
  return previousClose === undefined || previousClose === 0
    ? undefined
    : round(((latest.close / previousClose) - 1) * 100)
}

export function calculateSharedMetrics(daily: BarsBySymbol, now = new Date()) {
  return {
    iwmSpy: relativeReturn(daily, 'IWM', 'SPY', 5, now),
    rspSpy: relativeReturn(daily, 'RSP', 'SPY', 5, now),
    smhQqq: relativeReturn(daily, 'SMH', 'QQQ', 5, now),
    xlyXlp: relativeReturn(daily, 'XLY', 'XLP', 5, now),
    hygLqd: relativeReturn(daily, 'HYG', 'LQD', 5, now),
    tltReturn: currentSeriesReturn(daily.TLT ?? [], 5, now),
    uupReturn: currentSeriesReturn(daily.UUP ?? [], 5, now),
  }
}

export interface VolatilityContext {
  readonly expectedIndex?: 'VIX' | 'VXN'
  readonly exactReading?: IndexReading
  readonly proxyValue?: number
  readonly activeValue?: number
  readonly isProxy: boolean
  readonly provider: 'massive' | 'fred' | 'computed'
}

export function resolveVolatilityIndices(
  massiveResult: ProviderResult<readonly IndexReading[]>,
  fredResult: ProviderResult<readonly IndexReading[]>,
  now?: Date,
): readonly IndexReading[] {
  const massive = massiveResult.status.ok ? massiveResult.data ?? [] : []
  const fred = fredResult.status.ok ? fredResult.data ?? [] : []
  return (['VIX', 'VXN'] as const).flatMap((symbol) => {
    const massiveReading = massive.find((item) => item.symbol === symbol)
    const usableMassive = massiveReading && (!now || freshnessState(massiveReading.timestamp, 24 * 60, now) === 'fresh')
      ? massiveReading
      : undefined
    const reading = usableMassive ?? fred.find((item) => item.symbol === symbol)
    return reading ? [reading] : []
  })
}

export function resolveVolatilityContext(
  metric: AssetMetrics,
  indices: Partial<Record<'VIX' | 'VXN', IndexReading>>,
  now: Date,
): VolatilityContext {
  const expectedIndex = metric.symbol === 'SPY' ? 'VIX' : metric.symbol === 'QQQ' ? 'VXN' : undefined
  const candidate = expectedIndex ? indices[expectedIndex] : undefined
  const exactReading = candidate && freshnessState(candidate.timestamp, 24 * 60, now) === 'fresh'
    ? candidate
    : undefined
  return {
    expectedIndex,
    exactReading,
    proxyValue: metric.realizedVolatility,
    activeValue: exactReading?.value ?? metric.realizedVolatility,
    isProxy: exactReading === undefined,
    provider: exactReading ? exactReading.provider ?? 'massive' : 'computed',
  }
}

function buildAssetDataQuality(
  symbol: CoreAssetId,
  metric: AssetMetrics,
  indices: Partial<Record<'VIX' | 'VXN', IndexReading>>,
  shared: ReturnType<typeof calculateSharedMetrics>,
  daily: BarsBySymbol,
  rules: RuleConfig,
  now: Date,
): AssetDataQualitySummary {
  const volatility = resolveVolatilityContext(metric, indices, now)
  const dailyTimestamp = latestTimestamp(daily, [symbol])
  const breadthTimestamp = latestCompletedDailyTimestamp(daily, ['IWM', 'RSP'], now)
  const observations = [
    assessDataPointQuality({
      key: 'core_quote',
      provider: 'alpaca',
      timestamp: metric.timestamp,
      isAvailable: Number.isFinite(metric.price),
      frequency: '5Min',
      declaredDelaySeconds: 15 * 60,
      maxAgeSeconds: (rules.freshness.maxDelayMinutes + 15) * 60,
      isProxy: false,
      isCritical: true,
    }, now),
    assessDataPointQuality({
      key: 'volatility',
      provider: volatility.provider,
      timestamp: volatility.exactReading?.timestamp ?? dailyTimestamp,
      isAvailable: volatility.activeValue !== undefined,
      frequency: volatility.exactReading ? 'EOD' : '1Day',
      declaredDelaySeconds: volatility.exactReading ? 24 * 60 * 60 : 0,
      maxAgeSeconds: 4 * 24 * 60 * 60,
      isProxy: volatility.isProxy,
      isCritical: false,
    }, now),
    assessDataPointQuality({
      key: 'breadth',
      provider: 'computed',
      timestamp: breadthTimestamp,
      isAvailable: shared.iwmSpy !== undefined || shared.rspSpy !== undefined,
      frequency: '1Day',
      declaredDelaySeconds: 0,
      maxAgeSeconds: 4 * 24 * 60 * 60,
      isProxy: true,
      isCritical: false,
    }, now),
  ]
  return summarizeAssetDataQuality(observations)
}

function evaluateShadowSignal(input: {
  readonly symbol: CoreAssetId
  readonly raw: RawSignal
  readonly legacy: ResolvedSignal
  readonly stageContext: StageContext
  readonly dataQuality: AssetDataQualitySummary
  readonly db: ReturnType<typeof getSignalDatabase>
  readonly rules: RuleConfig
  readonly now: Date
  readonly shadowHistorySource: 'ALL' | 'SCHEDULER'
  readonly votes: readonly SectorVote[]
}): ShadowSignalDiagnostic {
  try {
    const shadowPrevious = input.shadowHistorySource === 'SCHEDULER'
      ? getLatestCompletedSchedulerShadowState(input.db, input.symbol, input.rules.ruleVersion)
      : getLatestShadowState(input.db, input.symbol, input.rules.ruleVersion)
    const candidateContext: StageContext = {
      ...input.stageContext,
      confirmationAllowed: input.dataQuality.allowsNewConfirmation,
    }
    const candidateResolved = resolveStage(input.raw, shadowPrevious, candidateContext, input.rules)
    const candidateSignal = applyCooldown(candidateResolved, shadowPrevious, input.rules.cooldownMinutes, input.now)
    const coverage = computeCoverage({
      symbolSupported: true,
      coreDataAvailable: true,
      templateImplemented: true,
      proxiedSectors: proxySectors(input.dataQuality),
      validatedSampleCount: countActionableSignals(input.db, input.symbol, input.rules.ruleVersion),
      passedOutOfSampleBenchmark: false,
    })
    return createShadowSignalDiagnostic({
      legacy: input.legacy,
      candidate: candidateSignal,
      dataQuality: input.dataQuality,
      capabilityCoverage: coverage.capabilityCoverage,
      ruleValidationStatus: coverage.ruleValidationStatus,
      candidateObservation: {
        marketDataAt: input.stageContext.marketDataAt ?? input.now.toISOString(),
        votes: input.votes,
      },
    })
  } catch {
    return createShadowErrorDiagnostic({ legacy: input.legacy, dataQuality: input.dataQuality })
  }
}

function latestTimestamp(daily: BarsBySymbol, symbols: readonly string[]): string | undefined {
  return symbols
    .flatMap((symbol) => daily[symbol]?.at(-1)?.timestamp ?? [])
    .sort()
    .at(-1)
}

function latestCompletedDailyTimestamp(
  daily: BarsBySymbol,
  symbols: readonly string[],
  now: Date,
): string | undefined {
  return symbols
    .flatMap((symbol) => completedDailyBars(daily[symbol] ?? [], now).at(-1)?.timestamp ?? [])
    .sort()
    .at(-1)
}

function proxySectors(quality: AssetDataQualitySummary): readonly SectorId[] {
  const sectorIds = new Set<SectorId>()
  for (const item of quality.observations) {
    if (!item.isProxy) continue
    if (item.key === 'volatility' || item.key === 'breadth') sectorIds.add(item.key)
  }
  return [...sectorIds]
}

function relativeReturn(
  daily: BarsBySymbol,
  numerator: string,
  denominator: string,
  periods: number,
  now: Date,
): number | undefined {
  const left = completedDailyBars(daily[numerator] ?? [], now)
  const rightByDate = new Map(completedDailyBars(daily[denominator] ?? [], now)
    .map((bar) => [newYorkDate(bar.timestamp), bar]))
  const pairs = left
    .flatMap((bar) => {
      const right = rightByDate.get(newYorkDate(bar.timestamp))
      return right ? [{ left: bar, right }] : []
    })
    .sort((a, b) => a.left.timestamp.localeCompare(b.left.timestamp))
  const latest = pairs.at(-1)
  if (!latest || !isCurrentDailyBar(latest.left, now) || !isCurrentDailyBar(latest.right, now)) return undefined
  const ratios = pairs.map(({ left: leftBar, right: rightBar }) => leftBar.close / rightBar.close)
  return percentReturn(ratios, periods)
}

function currentSeriesReturn(bars: readonly MarketBar[], periods: number, now: Date): number | undefined {
  const sorted = completedDailyBars(bars, now)
  const latest = sorted.at(-1)
  if (!latest || !isCurrentDailyBar(latest, now)) return undefined
  return percentReturn(sorted.map((bar) => bar.close), periods)
}

const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})
const NEW_YORK_TIME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function newYorkDate(timestamp: string): string {
  return NEW_YORK_DATE.format(new Date(timestamp))
}

function expectedLatestDailyDate(now: Date): string | undefined {
  const today = newYorkDate(now.toISOString())
  const timeParts = Object.fromEntries(NEW_YORK_TIME.formatToParts(now).map((part) => [part.type, part.value]))
  const minutes = Number(timeParts.hour) * 60 + Number(timeParts.minute)
  const current = getNyseTradingDay(today)
  const closeMinutes = current.closeTimeEt === '13:00' ? 13 * 60 : 16 * 60
  if (current.status === 'OPEN' && minutes >= closeMinutes + 15) return today

  const cursor = new Date(`${today}T12:00:00.000Z`)
  for (let offset = 1; offset <= 10; offset += 1) {
    const candidate = new Date(cursor.getTime() - offset * 86_400_000).toISOString().slice(0, 10)
    if (getNyseTradingDay(candidate).status === 'OPEN') return candidate
  }
  return undefined
}

function isCurrentDailyBar(bar: MarketBar, now: Date): boolean {
  const expected = expectedLatestDailyDate(now)
  return expected !== undefined && newYorkDate(bar.timestamp) === expected
}

function completedDailyBars(bars: readonly MarketBar[], now: Date): MarketBar[] {
  const expected = expectedLatestDailyDate(now)
  if (expected === undefined) return []
  return [...bars]
    .filter((bar) => newYorkDate(bar.timestamp) <= expected)
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
}

export function resolveDailyHistoryStart(now: Date, cohortStartedAt?: string): Date {
  const indicatorStart = new Date(now.getTime() - 430 * 24 * 60 * 60_000)
  if (!cohortStartedAt || Number.isNaN(Date.parse(cohortStartedAt))) return indicatorStart
  const cohortStart = new Date(Date.parse(cohortStartedAt) - 7 * 24 * 60 * 60_000)
  return cohortStart < indicatorStart ? cohortStart : indicatorStart
}

export function buildInputWatermark(
  daily: BarsBySymbol,
  intraday: BarsBySymbol,
  indices: readonly IndexReading[],
): string {
  const timestamps = (prefix: 'D' | 'I', bars: BarsBySymbol) => Object.entries(bars)
    .flatMap(([symbol, values]) => {
      const latest = values.at(-1)
      return latest ? [`${prefix}:${symbol}@${latest.timestamp}:${latest.open},${latest.high},${latest.low},${latest.close},${latest.volume},${latest.vwap ?? ''}`] : []
    })
  const canonical = [
    ...timestamps('D', daily),
    ...timestamps('I', intraday),
    ...indices.map((reading) => `X:${reading.symbol}@${reading.timestamp}:${reading.value},${reading.previous ?? ''}`),
  ].sort().join('|')
  return `market-input:v1:${createHash('sha256').update(canonical).digest('hex')}`
}

function buildAssetSnapshot(
  metric: AssetMetrics,
  votes: readonly SectorVote[],
  finalSignal: ResolvedSignal,
  confirmations: number,
  confirmationsRequired: number,
  confirmationChecks: readonly { id: ConfirmationConditionId; met: boolean }[],
  dailyBars: readonly MarketBar[],
): AssetSnapshot {
  return {
    id: metric.symbol,
    name: ASSET_PROFILE_REGISTRY.get(metric.symbol)?.displayName ?? metric.symbol,
    price: formatPrice(metric.price),
    change: formatPercentOptional(metric.change),
    changeDirection: (metric.change ?? 0) >= 0 ? 'up' : 'down',
    direction: finalSignal.direction,
    stage: finalSignal.stage,
    confirmations,
    confirmationsRequired,
    source: 'Alpaca 完整 SIP · 常规交易时段',
    updated: formatEasternTime(metric.timestamp),
    votes,
    confirmationChecks,
    levels: findPriceLevels(dailyBars, metric.price),
  }
}

export function buildVotes(
  metric: AssetMetrics,
  indices: Partial<Record<'VIX' | 'VXN', IndexReading>>,
  shared: ReturnType<typeof calculateSharedMetrics>,
  rules: RuleConfig,
  now: Date,
): readonly SectorVote[] {
  const breadth = averageDefined([shared.iwmSpy, shared.rspSpy])
  const volatility = resolveVolatilityContext(metric, indices, now)
  const rotation = metric.symbol === 'SMH' ? shared.smhQqq : shared.xlyXlp

  return [
    priceVote(metric, rules.price),
    volatilityVote(volatility.activeValue, rules.volatility.extreme, rules.volatility.watch, '波动率压力'),
    signedVote('breadth', breadth, rules.breadth.buyThreshold, rules.breadth.sellThreshold, '宽度代理 5 日相对表现'),
    signedVote('rotation', rotation, rules.rotation.buyThreshold, rules.rotation.sellThreshold, '风险行业相对强弱'),
    signedVote('crossAsset', shared.hygLqd, rules.crossAsset.buyThreshold, rules.crossAsset.sellThreshold, '信用代理 HYG/LQD'),
    sentimentVote(now),
  ]
}

/**
 * Direction is always NEUTRAL: PRD explicitly forbids this sector from casting an
 * independent buy/sell vote (Fear & Greed already folds in momentum/breadth/VIX/credit
 * that other sectors compute directly, so voting here would double-count them). This
 * only surfaces real event-calendar context; strength flags proximity for display.
 */
function sentimentVote(now: Date): SectorVote {
  const calendar = loadEventCalendar()
  const nearby = findNearbyEvent(calendar.events, now)
  if (!nearby) return { sector: 'sentiment', direction: 'NEUTRAL', strength: 'NORMAL', label: '近期无重大事件' }

  const label = nearby.daysAway === 0 ? `今日${nearby.event.label}` : `${nearby.daysAway} 天后${nearby.event.label}`
  return { sector: 'sentiment', direction: 'NEUTRAL', strength: nearby.daysAway === 0 ? 'EXTREME' : 'WATCH', label }
}

function priceVote(metric: AssetMetrics, priceRules: RuleConfig['price']): SectorVote {
  if ((metric.rsi6 ?? 50) <= priceRules.extremeRsi || (metric.return5 ?? 0) <= priceRules.extremeReturn5) {
    return {
      sector: 'price',
      direction: 'BUY',
      strength: 'EXTREME',
      label: `RSI(6) ${formatOptional(metric.rsi6)}`,
      value: metric.return5 ?? metric.rsi6,
      vwapDistance: metric.vwapDistance,
    }
  }
  if ((metric.rsi6 ?? 50) < priceRules.watchRsi || (metric.drawdown25 ?? 0) <= priceRules.watchDrawdown25) {
    return {
      sector: 'price',
      direction: 'BUY',
      strength: 'WATCH',
      label: '价格进入超卖观察区',
      value: metric.return5 ?? metric.rsi6,
      vwapDistance: metric.vwapDistance,
    }
  }
  if ((metric.rsi6 ?? 50) >= priceRules.overheatRsi || (metric.return5 ?? 0) >= priceRules.overheatReturn5) {
    return {
      sector: 'price',
      direction: 'SELL',
      strength: 'EXTREME',
      label: '价格进入过热区',
      value: metric.return5 ?? metric.rsi6,
      vwapDistance: metric.vwapDistance,
    }
  }
  return {
    sector: 'price',
    direction: 'NEUTRAL',
    strength: 'NORMAL',
    label: '价格状态正常',
    value: metric.return5 ?? metric.rsi6,
    vwapDistance: metric.vwapDistance,
  }
}

/**
 * Direction is always NEUTRAL from v0.4. Volatility measures how wide the range of
 * outcomes is, not which way it points — a VIX spike and an oversold RSI are two
 * readings of the same selloff, so letting both cast a buy vote counted one piece of
 * evidence twice and made a crash look like three-sector conviction. This is the same
 * rule already applied to `sentiment`, now applied consistently.
 *
 * The reading is still carried in `value` and `strength`: it drives the displayed
 * evidence and the VOLATILITY_RELIEF confirmation check, which compares the current
 * level with the one captured at Setup. Only the direction vote is withdrawn.
 */
function volatilityVote(value: number | undefined, extreme: number, watch: number, label: string): SectorVote {
  const sector: SectorId = 'volatility'
  if (value === undefined) return { sector, direction: 'NEUTRAL', strength: 'NORMAL', label: `${label}不可用` }
  if (value >= extreme) return { sector, direction: 'NEUTRAL', strength: 'EXTREME', label: `${label} ${round(value, 1)}`, value }
  if (value >= watch) return { sector, direction: 'NEUTRAL', strength: 'WATCH', label: `${label}偏高`, value }
  return { sector, direction: 'NEUTRAL', strength: 'NORMAL', label: `${label}正常`, value }
}

function signedVote(
  sector: SectorId,
  value: number | undefined,
  buyThreshold: number,
  sellThreshold: number,
  label: string,
  inverted = false,
): SectorVote {
  if (value === undefined) return { sector, direction: 'NEUTRAL', strength: 'NORMAL', label: `${label}不可用` }
  const isBuy = inverted ? value <= buyThreshold : value >= buyThreshold
  const isSell = inverted ? value >= sellThreshold : value <= sellThreshold
  if (isBuy) return { sector, direction: 'BUY', strength: 'WATCH', label: `${label} ${formatPercent(value)}`, value }
  if (isSell) return { sector, direction: 'SELL', strength: 'WATCH', label: `${label} ${formatPercent(value)}`, value }
  return { sector, direction: 'NEUTRAL', strength: 'NORMAL', label: `${label}中性`, value }
}

export function buildQuickView(
  asset: AssetSnapshot,
  metric: AssetMetrics,
  indices: Partial<Record<'VIX' | 'VXN', IndexReading>>,
  shared: ReturnType<typeof calculateSharedMetrics>,
  rules: RuleConfig,
  now = new Date(),
): QuickViewCopy {
  const evidence = deriveSignal(asset.votes, rules.stage)
  const headline = asset.stage === 'CONFIRMED'
    ? (asset.direction === 'BUY' ? '买方方向已确认' : '卖方方向已确认')
    : asset.stage === 'INVALIDATED'
      ? '此前信号已失效'
      : asset.direction === 'BUY' && asset.stage === 'SETUP'
        ? '买方机会正在形成'
        : asset.direction === 'SELL' && asset.stage === 'SETUP'
          ? '卖方信号正在形成'
          : asset.direction === 'BUY' && asset.stage === 'WATCH'
            ? '进入买方观察区'
            : asset.direction === 'SELL' && asset.stage === 'WATCH'
              ? '进入卖方观察区'
              : asset.direction === 'BUY' && asset.stage === 'NORMAL'
                ? '买方略占优，市场仍属正常'
                : asset.direction === 'SELL' && asset.stage === 'NORMAL'
                  ? '卖方略占优，市场仍属正常'
                  : asset.direction === 'CONFLICT'
                    ? '方向仍有分歧'
                    : '市场状态暂时正常'
  const action = asset.stage === 'CONFIRMED'
    ? (asset.direction === 'BUY'
      ? '仅作研究提示；如需介入，保持小额分批并设置失效条件'
      : '仅作研究提示；降低额外风险敞口并等待企稳')
    : asset.stage === 'INVALIDATED'
      ? '回到常规操作，不追认此前信号'
      : asset.stage === 'SETUP'
        ? '分批观察，等待确认'
        : asset.stage === 'WATCH'
          ? '保持小仓位观察'
          : '维持常规定投'
  const isOpposing = (vote: SectorVote) =>
    asset.direction === 'BUY' ? vote.direction === 'SELL' : asset.direction === 'SELL' ? vote.direction === 'BUY' : false
  const isSupporting = (vote: SectorVote) =>
    asset.direction === 'BUY' || asset.direction === 'SELL' ? vote.direction === asset.direction : vote.direction !== 'NEUTRAL'
  const confirmationChecks = buildQuickViewConfirmationChecks(
    asset.direction,
    metric,
    asset.votes,
    asset.confirmationChecks,
  )
  const confirmationMissing = buildConfirmationMissing(confirmationChecks, asset.confirmationsRequired)
  const met = [
    ...asset.votes.filter(isSupporting).map((vote) => vote.label),
    ...(asset.stage === 'SETUP' || asset.stage === 'CONFIRMED'
      ? confirmationChecks.filter((check) => check.met).map((check) => check.metLabel)
      : []),
  ]
  const opposing = asset.votes.filter(isOpposing).map((vote) => `反向信号：${vote.label}`)
  const missing = asset.stage === 'CONFIRMED'
    ? []
    : asset.stage === 'INVALIDATED'
      ? ['等待重新形成同方向共振']
      : asset.stage === 'SETUP'
        ? confirmationMissing
        : asset.stage === 'WATCH'
          ? [setupEvidenceGap(asset, evidence, rules)]
          : [`至少 ${rules.stage.watchSectors} 个同方向独立板块进入观察区`]
  const next = asset.stage === 'WATCH'
    ? ['等待足够的同方向板块形成 Setup', '进入 Setup 后，再评估价格与其他独立确认条件']
    : asset.stage === 'SETUP'
      ? confirmationMissing
      : asset.stage === 'CONFIRMED'
        ? ['持续跟踪失效条件，确认不等于长期有效']
        : ['观察价格与 VWAP 的关系', '等待市场宽度和波动率改善']
  const volatility = resolveVolatilityContext(metric, indices, now)
  const volatilityName = volatility.exactReading === undefined
    ? '实现波动代理'
    : asset.id === 'SPY' ? 'VIX' : 'VXN'

  return {
    headline,
    stage: `${stageLabel(asset.stage)} · ${
      asset.stage === 'SETUP' ? '尚未确认'
        : asset.stage === 'CONFIRMED' ? '规则内条件已满足 · 尚未完成样本验证'
          : asset.stage === 'INVALIDATED' ? '等待重新评估'
            : '继续观察'
    }`,
    action,
    explanation: `${evidence.buyEvidence} 个买方板块、${evidence.sellEvidence} 个卖方板块参与当前判断。行情来自 Alpaca 完整 SIP，时间约延迟 15 分钟；阈值仍属于待验证的规则版本 ${rules.ruleVersion}。`,
    met: met.length > 0 ? met : ['暂无独立板块触发'],
    missing,
    invalidation: ['核心行情超过允许延迟', `反方向板块增至 ${rules.invalidation.opposingSectorCount} 个`],
    next,
    caution: [...opposing, '当前规则尚未完成历史样本外验证', '延迟行情不适合盘中精确择时'],
    metrics: [
      { sector: 'price', value: `RSI(6) ${formatOptional(metric.rsi6)}`, threshold: `极端：≤ ${rules.price.extremeRsi}` },
      { sector: 'volatility', value: `${volatilityName} ${formatOptional(volatility.activeValue)}${volatilityName.includes('代理') ? '%' : ''}`, threshold: `不参与方向投票；观察：≥ ${rules.volatility.watch}` },
      { sector: 'breadth', value: `IWM/SPY ${formatPercentOptional(shared.iwmSpy)}`, threshold: `走强：≥ ${rules.breadth.buyThreshold}% · 恶化：≤ ${rules.breadth.sellThreshold}%` },
      { sector: 'rotation', value: `${asset.id === 'SMH' ? 'SMH/QQQ' : 'XLY/XLP'} ${formatPercentOptional(asset.id === 'SMH' ? shared.smhQqq : shared.xlyXlp)}`, threshold: '等待风险偏好转强' },
      { sector: 'crossAsset', value: `HYG/LQD ${formatPercentOptional(shared.hygLqd)}`, threshold: `信用压力：≤ ${rules.crossAsset.sellThreshold}%` },
      { sector: 'sentiment', value: findVote(asset.votes, 'sentiment').label, threshold: '不参与方向投票，仅提示事件窗口' },
    ],
  }
}

interface QuickViewConfirmationCheck {
  readonly met: boolean
  readonly metLabel: string
  readonly missingLabel: string
}

function buildConfirmationMissing(
  checks: readonly QuickViewConfirmationCheck[],
  requiredCount: number,
): readonly string[] {
  const remaining = Math.max(0, requiredCount - checks.filter(({ met }) => met).length)
  if (remaining === 0) return []
  const alternatives = checks.filter(({ met }) => !met).map(({ missingLabel }) => missingLabel)
  const selectionLabel = remaining === 1 ? '以下任一' : `以下任选 ${remaining} 项`
  return [`还需 ${remaining} 项确认条件（${selectionLabel}：${alternatives.join(' / ')}）`]
}

function buildQuickViewConfirmationChecks(
  direction: AssetSnapshot['direction'],
  metric: AssetMetrics,
  votes: readonly SectorVote[],
  persistedChecks?: readonly { id: string; met: boolean }[],
): readonly QuickViewConfirmationCheck[] {
  const evaluated = persistedChecks
    ?.filter((check): check is { id: ConfirmationConditionId; met: boolean } => isConfirmationConditionId(check.id))
    ?? evaluateConfirmationConditions(direction, {
      isFresh: true,
      vwapDistance: metric.vwapDistance,
      volatilityVote: findVote(votes, 'volatility'),
      rotationVote: findVote(votes, 'rotation'),
      breadthVote: findVote(votes, 'breadth'),
    })
  return evaluated.map(({ id, met }) => ({
    met,
    ...confirmationConditionCopy(id, direction, metric.vwapDistance),
  }))
}

function isConfirmationConditionId(value: string): value is ConfirmationConditionId {
  return value === 'VWAP'
    || value === 'VOLATILITY_RELIEF'
    || value === 'ROTATION_OR_BREADTH'
    || value === 'ROTATION'
    || value === 'BREADTH'
}

function confirmationConditionCopy(
  id: ConfirmationConditionId,
  direction: AssetSnapshot['direction'],
  vwapDistance: number | undefined,
): Pick<QuickViewConfirmationCheck, 'metLabel' | 'missingLabel'> {
  if (id === 'VWAP') {
    const relation = direction === 'SELL' ? '低于' : '高于'
    return {
      metLabel: `价格${relation}当日 VWAP`,
      missingLabel: vwapDistance === undefined ? '缺少可用的当日 VWAP 关系' : `价格尚未${relation}当日 VWAP`,
    }
  }
  if (id === 'VOLATILITY_RELIEF') {
    return { metLabel: '波动率买方压力已缓和', missingLabel: '波动率买方压力尚未缓和' }
  }
  if (id === 'ROTATION_OR_BREADTH') {
    return {
      metLabel: '市场宽度或行业轮动较 Setup 时改善',
      missingLabel: '市场宽度或行业轮动尚未较 Setup 时改善',
    }
  }
  if (id === 'ROTATION') {
    return { metLabel: '行业轮动较 Setup 时转弱', missingLabel: '行业轮动尚未较 Setup 时转弱' }
  }
  return { metLabel: '市场宽度较 Setup 时转弱', missingLabel: '市场宽度尚未较 Setup 时转弱' }
}

function setupEvidenceGap(
  asset: AssetSnapshot,
  evidence: ReturnType<typeof deriveSignal>,
  rules: RuleConfig,
): string {
  if (asset.direction !== 'BUY' && asset.direction !== 'SELL') {
    return `进入 Setup 前，买卖证据需要形成明确多数并达到 ${rules.stage.setupSectors} 个同方向板块`
  }
  const supportingEvidence = asset.direction === 'BUY' ? evidence.buyEvidence : evidence.sellEvidence
  const remaining = Math.max(0, rules.stage.setupSectors - supportingEvidence)
  if (remaining === 0) return '同方向板块已达到 Setup 数量门槛，等待状态门槛完成评估'
  return `距进入 Setup 还缺 ${remaining} 个同方向独立板块`
}

/**
 * IWM/SPY feeds the breadth vote and HYG/LQD feeds the crossAsset vote, so those two
 * readings really do move the conclusion. The rest only explains it, and splitting the
 * rest tells the reader why it is on the page: RISK is the risk backdrop (volatility and
 * sentiment, both barred from voting), MACRO is rates and the dollar, which are not
 * inputs to any vote at all.
 */
const DIRECTION_PULSE_LABELS: ReadonlySet<string> = new Set(['IWM / SPY', 'HYG / LQD'])
const RISK_PULSE_LABELS: ReadonlySet<string> = new Set(['VIX', 'VXN', 'Fear & Greed'])

export function pulseRole(label: string): NonNullable<PulseMetric['role']> {
  if (DIRECTION_PULSE_LABELS.has(label)) return 'DIRECTION'
  return RISK_PULSE_LABELS.has(label) ? 'RISK' : 'MACRO'
}

function buildPulseMetrics(
  indices: Partial<Record<'VIX' | 'VXN', IndexReading>>,
  tenYearYield: FredReading | undefined,
  shared: ReturnType<typeof calculateSharedMetrics>,
  metrics: Record<CoreAssetId, AssetMetrics>,
  now: Date,
  fearGreed?: FearGreedReading,
): readonly PulseMetric[] {
  const spyVolatility = resolveVolatilityContext(metrics.SPY, indices, now)
  const qqqVolatility = resolveVolatilityContext(metrics.QQQ, indices, now)
  return ([
    volatilityPulse('VIX', spyVolatility, 'SPY'),
    volatilityPulse('VXN', qqqVolatility, 'QQQ'),
    buildTenYearYieldPulse(tenYearYield),
    simplePulse('UUP（美元代理）', shared.uupReturn, shared.uupReturn, 'DELAYED', '%'),
    simplePulse('IWM / SPY', shared.iwmSpy, shared.iwmSpy, 'DELAYED', '%'),
    simplePulse('HYG / LQD', shared.hygLqd, shared.hygLqd, 'DELAYED', '%'),
    fearGreedPulse(fearGreed, now),
  ] as readonly PulseMetric[]).map((metric) => ({ ...metric, role: pulseRole(metric.label) }))
}

export function buildTenYearYieldPulse(reading: FredReading | undefined): PulseMetric {
  if (reading && (reading.previous === undefined || reading.previous === 0)) {
    return {
      label: 'US10Y',
      value: `${round(reading.value, 3)}%`,
      change: '暂无日变化',
      movement: 'neutral',
      frequency: 'EOD',
    }
  }
  const change = reading?.previous === undefined || reading.previous === 0
    ? undefined
    : ((reading.value / reading.previous) - 1) * 100
  return simplePulse('US10Y', reading?.value, change, 'EOD', '%')
}

function fearGreedPulse(reading: FearGreedReading | undefined, now: Date): PulseMetric {
  const fresh = isFearGreedFresh(reading, now) ? reading : undefined
  return {
    label: 'Fear & Greed',
    value: fresh ? `${round(fresh.value, 1)}` : '不可用',
    change: fresh ? `${fresh.rating} · 仅作背景` : 'CNN 数据暂不可用',
    movement: 'neutral',
    frequency: 'CONTEXT',
    context: fresh ? 'CNN 页面内部数据 · 不参与投票' : '不使用本地推算值',
  }
}

function isFearGreedFresh(reading: FearGreedReading | undefined, now: Date): reading is FearGreedReading {
  if (!reading) return false
  const timestamp = Date.parse(reading.timestamp)
  if (Number.isNaN(timestamp)) return false
  const age = now.getTime() - timestamp
  return age >= -5 * 60_000 && age <= 3 * 24 * 60 * 60_000
}

function volatilityPulse(
  label: 'VIX' | 'VXN',
  volatility: VolatilityContext,
  proxyAsset: CoreAssetId,
): PulseMetric {
  if (volatility.exactReading) return indexPulse(label, volatility.exactReading)
  return {
    label,
    value: '不可用',
    change: volatility.proxyValue === undefined ? '代理也不可用' : `代理 ${proxyAsset} 实现波动率 ${round(volatility.proxyValue)}%`,
    movement: 'neutral',
    frequency: 'EOD',
    context: '规则使用代理，不等同于波动率指数',
  }
}

function indexPulse(label: string, reading: IndexReading | undefined): PulseMetric {
  const change = reading?.previous ? ((reading.value / reading.previous) - 1) * 100 : undefined
  return {
    ...simplePulse(label, reading?.value, change, 'EOD'),
    context: reading?.provider === 'fred' ? 'FRED 官方日收盘' : 'Massive EOD',
  }
}

function simplePulse(label: string, value: number | undefined, change: number | undefined, frequency: PulseMetric['frequency'], suffix = ''): PulseMetric {
  return {
    label,
    value: value === undefined ? '不可用' : `${round(value, 3)}${suffix}`,
    change: change === undefined ? '等待数据' : formatPercent(change),
    movement: change === undefined ? 'neutral' : change >= 0 ? 'up' : 'down',
    frequency,
  }
}

export function buildDetails(
  metric: AssetMetrics,
  indices: Partial<Record<'VIX' | 'VXN', IndexReading>>,
  shared: ReturnType<typeof calculateSharedMetrics>,
  rules: RuleConfig,
  now: Date,
  fearGreed?: FearGreedReading,
): Record<SectorId, readonly DetailRow[]> {
  const row = (name: string, current: string, threshold: string, contribution: string, source: string): DetailRow => ({
    metric: name,
    current,
    threshold,
    trend: '最新',
    contribution,
    freshness: source,
  })
  const volatility = resolveVolatilityContext(metric, indices, now)
  return {
    price: [
      row('RSI(6)', formatOptional(metric.rsi6), `≤ ${rules.price.extremeRsi} 极端`, '价格票', 'Alpaca 延迟 SIP'),
      row('5 日收益', formatPercentOptional(metric.return5), `≤ ${rules.price.extremeReturn5}%`, '价格票', 'Alpaca 延迟 SIP'),
      row('距 VWAP', formatPercentOptional(metric.vwapDistance), '> 0 确认', '确认条件', 'Alpaca 延迟 SIP'),
    ],
    volatility: [
      ...(volatility.expectedIndex ? [row(
        volatility.expectedIndex,
        formatOptional(volatility.exactReading?.value),
        `≥ ${rules.volatility.extreme} 极端`,
        '波动率票',
        volatility.exactReading?.provider === 'fred' ? 'FRED 官方日收盘' : 'Massive EOD',
      )] : []),
      row('20 日实现波动率', `${formatOptional(metric.realizedVolatility)}%`, '滚动观察', '代理', 'Alpaca 延迟 SIP'),
    ],
    breadth: [
      row('IWM / SPY 5 日', formatPercentOptional(shared.iwmSpy), `≤ ${rules.breadth.buyThreshold}%`, '宽度票', 'Alpaca 延迟 SIP'),
      row('RSP / SPY 5 日', formatPercentOptional(shared.rspSpy), `≤ ${rules.breadth.buyThreshold}%`, '宽度票', 'Alpaca 延迟 SIP'),
    ],
    rotation: [
      row('SMH / QQQ 5 日', formatPercentOptional(shared.smhQqq), `> ${rules.rotation.buyThreshold}%`, '轮动票', 'Alpaca 延迟 SIP'),
      row('XLY / XLP 5 日', formatPercentOptional(shared.xlyXlp), `> ${rules.rotation.buyThreshold}%`, '轮动票', 'Alpaca 延迟 SIP'),
    ],
    crossAsset: [
      row('HYG / LQD 5 日', formatPercentOptional(shared.hygLqd), `≤ ${rules.crossAsset.sellThreshold}% 风险`, '跨资产票', 'Alpaca 延迟 SIP'),
      row('TLT 5 日', formatPercentOptional(shared.tltReturn), '背景数据', '中性', 'Alpaca 延迟 SIP'),
      row('UUP 5 日', formatPercentOptional(shared.uupReturn), '美元代理', '中性', 'Alpaca 延迟 SIP'),
    ],
    sentiment: [
      row(
        'Fear & Greed',
        isFearGreedFresh(fearGreed, now) ? `${round(fearGreed.value, 1)} · ${fearGreed.rating}` : '未接入',
        '仅作背景，不设投票阈值',
        '不计票',
        isFearGreedFresh(fearGreed, now) ? 'CNN 页面内部数据' : 'CNN 数据暂不可用 · 不使用本地推算',
      ),
      row('近期重大事件', sentimentVote(now).label, '不重复计票，仅提示窗口', '中性', '官方发布日程'),
    ],
  }
}

function mergeProviderStatuses(statuses: readonly ProviderStatus[]): readonly ProviderStatus[] {
  const byId = new Map<ProviderStatus['id'], ProviderStatus>()
  statuses.forEach((status) => {
    const existing = byId.get(status.id)
    if (!existing || (!status.ok && existing.ok) || (status.updatedAt ?? '') > (existing.updatedAt ?? '')) {
      byId.set(status.id, status)
    }
  })
  return [...byId.values()]
}

function averageDefined(values: readonly (number | undefined)[]): number | undefined {
  const available = values.filter((value): value is number => value !== undefined)
  return available.length > 0 ? round(available.reduce((sum, value) => sum + value, 0) / available.length) : undefined
}

function formatPrice(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatPercent(value: number): string {
  return `${value >= 0 ? '+' : ''}${round(value, 2)}%`
}

function formatPercentOptional(value: number | undefined): string {
  return value === undefined ? '不可用' : formatPercent(value)
}

function formatOptional(value: number | undefined): string {
  return value === undefined ? '不可用' : String(round(value, 2))
}

function formatEasternTime(timestamp: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

function stageLabel(stage: AssetSnapshot['stage']): string {
  return stage === 'SETUP' ? 'Setup' : stage === 'WATCH' ? '观察' : stage === 'CONFIRMED' ? '已确认' : stage === 'INVALIDATED' ? '已失效' : '正常'
}
