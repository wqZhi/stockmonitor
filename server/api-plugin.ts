import type { Plugin } from 'vite'

import type { DashboardApiError, DashboardApiResponse } from '../src/api/dashboard.ts'
import type { SettingsPayload } from '../src/api/settings.ts'
import { normalizeMarketSymbol } from '../src/types.ts'
import {
  loadRuleConfig,
  parseRuleConfigPatch,
  RuleConfigPatchError,
  updateRuleConfig,
  type RuleConfig,
  type RuleConfigPatch,
} from './config/rules.ts'
import { buildDashboard, CoreDataUnavailableError } from './market/dashboard-service.ts'
import { validateEtfSymbol, SymbolValidationError } from './market/symbol-validation.ts'
import { WatchlistService, WatchlistServiceError, type DefaultWatchlist } from './market/watchlist-service.ts'
import { getSignalDatabase, openSignalDatabase } from './db/database.ts'
import { SqliteWatchlistRepository, type NewWatchlistItem, type WatchlistItem } from './db/watchlist-repository.ts'
import { MassiveProvider } from './providers/massive.ts'
import { AlpacaProvider } from './providers/alpaca.ts'
import { buildDipReport, DIP_SYMBOLS } from './dip/dip-plan.ts'
import { FredProvider } from './providers/fred.ts'
import { SqliteRotationRepository } from './db/rotation-repository.ts'
import { buildRotationReport, loadRotationBars } from './dip/rotation-service.ts'
import { SqliteDcaPlanRepository } from './db/dca-plan-repository.ts'
import { buildPlanReport } from './plan/plan-service.ts'
import { normalizeWeights } from './plan/mix.ts'
import { easternSessionDate } from '../src/lib/eastern-session.ts'
import { AlpacaWheelReader, type AlpacaWheelReaderApi, type WheelOptionStrategy } from './providers/alpaca-wheel.ts'
import { buildWatchlistQuotes } from './market/watchlist-quotes.ts'
import { SqlitePersonalizationRepository } from './db/personalization-repository.ts'
import { PersonalizationService, PersonalizationServiceError } from './personalization/service.ts'
import type { PersonalizationInput } from './personalization/decision.ts'
import { SqliteSingleStockProfileRepository } from './db/single-stock-profile-repository.ts'
import { SqliteSingleStockResearchRepository, type ResearchObservation, type ResearchOutcome } from './db/single-stock-research-repository.ts'
import { SingleStockAnalysisService, SingleStockAnalysisError } from './single-stock/service.ts'
import { createCikLookup } from './single-stock/cik-lookup.ts'
import { SecXbrlProvider } from './providers/sec-xbrl.ts'
import { OUTCOME_METHOD_VERSION, RESEARCH_RULE_VERSION } from './single-stock/research-rules.ts'
import { summarizeSingleStockResearch, type MatureResearchSample } from './single-stock/research-summary.ts'
import { SqliteWheelRepository } from './db/wheel-repository.ts'
import {
  SqliteOpportunityRepository,
  type OpportunityFeedbackRating,
  type OpportunityMarketState,
} from './db/opportunity-repository.ts'
import { OpportunityRadarService } from './opportunity/read-service.ts'
import {
  appendCommitmentEvent, listCommitments, recordCommitment, recordCommitmentAdd,
  type AppendCommitmentEventInput, type RadarCommitment, type RecordCommitmentAddInput,
  type RecordCommitmentInput,
} from './db/radar-commitment-repository.ts'
import {
  CommitmentRequestError, parseAppendEvent, parseCommitmentAdd, parseCreateCommitment,
} from './radar/commitment-request.ts'
import { RANK_RULE_VERSION } from './radar/ranker.ts'
import { buildRadarScorecards } from './radar/scorecard-service.ts'
import { dimensionPercentiles } from './radar/candidate-detail.ts'
import { MINIMUM_INDEPENDENT_PERIODS } from './radar/scorecard.ts'
import {
  candidateDetail, candidateHistory, countRankingSessions, ignoreSymbol, latestRankingSnapshot,
  listIgnoredSymbols, unignoreSymbol,
} from './db/radar-ranking-repository.ts'
import { WheelService, WheelServiceError, type WheelApiService } from './wheel/service.ts'
import type {
  CreateWheelCycleRequest,
  CreateWheelLegRequest,
  RecordWheelLegObservationRequest,
  RecordWheelLegEventRequest,
  SaveWheelSettingsRequest,
  WheelEventCheck,
  WheelLegEvent,
  WheelStrategy,
} from '../src/api/wheel.ts'

interface ApiPluginConfig {
  alpacaKeyId?: string
  alpacaSecretKey?: string
  alpacaPaperKeyId?: string
  alpacaPaperSecretKey?: string
  massiveApiKey?: string
  fredApiKey?: string
  singleStockResearchEnabled?: boolean
  opportunityRadarEnabled?: boolean
  opportunityDbPath?: string
}

const CACHE_MILLISECONDS = 60_000
const MAX_REQUEST_BODY_BYTES = 8 * 1024
const SYMBOL_VALIDATION_CACHE_MILLISECONDS = 60_000
const MAX_SYMBOL_VALIDATION_CACHE_ENTRIES = 256
const SINGLE_STOCK_ANALYSIS_CACHE_MILLISECONDS = 60_000
const MAX_SINGLE_STOCK_ANALYSIS_CACHE_ENTRIES = 256
const LOCAL_APP_AUTHORITIES = new Set(['127.0.0.1:5173', 'localhost:5173', '[::1]:5173'])

export interface MarketApiDependencies {
  buildDashboard?: (config: ApiPluginConfig) => Promise<DashboardApiResponse>
  loadRuleConfig?: () => RuleConfig
  updateRuleConfig?: (patch: RuleConfigPatch) => RuleConfig
  maxRequestBodyBytes?: number
  now?: () => number
  watchlistService?: WatchlistApiService
  symbolValidationCacheTtlMs?: number
  personalizationService?: PersonalizationApiService
  singleStockAnalysisService?: SingleStockAnalysisApiService
  singleStockAnalysisCacheTtlMs?: number
  singleStockResearchService?: SingleStockResearchApiService
  singleStockResearchEnabled?: boolean
  wheelService?: WheelApiService
  wheelMarketReader?: AlpacaWheelReaderApi
  opportunityRadarEnabled?: boolean
  opportunityRadarService?: OpportunityRadarApiService
  radarCommitmentService?: RadarCommitmentApiService
  radarCandidateService?: RadarCandidateApiService
}

/**
 * The commitment ledger behind the HTTP routes, injected so tests never touch the live
 * database — the ledger is append-only, so a stray test write could not be undone.
 */
export interface RadarCandidateApiService {
  readonly latest: () => ReturnType<typeof latestRankingSnapshot> | Promise<ReturnType<typeof latestRankingSnapshot>>
  readonly countSessions: () => number | Promise<number>
  readonly listIgnored: () => readonly string[] | Promise<readonly string[]>
  readonly scorecard: (asOf: string) => unknown | Promise<unknown>
  readonly detail: (symbol: string) => unknown | Promise<unknown>
  /** Daily closes for the price chart; absent when market data cannot be read. */
  readonly closes?: (symbol: string) => Promise<readonly { date: string; close: number }[] | undefined>
  readonly ignore: (symbol: string, at: string) => void | Promise<void>
  readonly unignore: (symbol: string) => void | Promise<void>
}

export function createSqliteRadarCandidateService(
  database: ReturnType<typeof getSignalDatabase>,
  getDailyCloses?: (symbol: string) => Promise<readonly { date: string; close: number }[] | undefined>,
): RadarCandidateApiService {
  return Object.freeze({
    latest: () => latestRankingSnapshot(database),
    countSessions: () => countRankingSessions(database),
    listIgnored: () => listIgnoredSymbols(database),
    // 最近收盘价来自当日名单本身；名单外的持仓没有价格，会被记成 unpriced 而不是 0%
    detail: (symbol: string) => {
      const snapshot = latestRankingSnapshot(database, 100_000)
      const candidate = snapshot?.candidates.find((row) => row.symbol === symbol.toUpperCase())
      if (!snapshot || !candidate) return null
      return {
        candidate,
        history: candidateHistory(database, symbol),
        // 分位算自同一场次、同一批通过门禁的候选——真实位置，不是综合分
        percentiles: dimensionPercentiles(snapshot, candidate),
        poolSize: snapshot.scoredSize,
      }
    },
    scorecard: (asOf: string) => buildRadarScorecards({
      database,
      asOf,
      latestCloses: Object.fromEntries((latestRankingSnapshot(database, 100_000)?.candidates ?? [])
        .map((candidate) => [candidate.symbol, candidate.closePrice])),
    }),
    ignore: (symbol: string, at: string) => ignoreSymbol(database, symbol, at),
    unignore: (symbol: string) => unignoreSymbol(database, symbol),
    ...(getDailyCloses ? { closes: getDailyCloses } : {}),
  })
}

export interface RadarCommitmentApiService {
  readonly list: (options: { readonly status?: 'OPEN' | 'CLOSED'; readonly asOf: string })
    => readonly RadarCommitment[] | Promise<readonly RadarCommitment[]>
  readonly create: (input: RecordCommitmentInput) => void | Promise<void>
  readonly appendEvent: (input: AppendCommitmentEventInput) => void | Promise<void>
  readonly recordAdd: (input: RecordCommitmentAddInput) => void | Promise<void>
}

export function createSqliteRadarCommitmentService(
  database: ReturnType<typeof getSignalDatabase>,
): RadarCommitmentApiService {
  return Object.freeze({
    list: (options: { readonly status?: 'OPEN' | 'CLOSED'; readonly asOf: string }) =>
      listCommitments(database, options),
    create: (input: RecordCommitmentInput) => recordCommitment(database, input),
    appendEvent: (input: AppendCommitmentEventInput) => appendCommitmentEvent(database, input),
    recordAdd: (input: RecordCommitmentAddInput) => recordCommitmentAdd(database, input),
  })
}

export interface OpportunityRadarApiService {
  getStatus(now: string): unknown | Promise<unknown>
  list(input: Readonly<{
    lifecycle: 'ACTIVE' | 'CLOSED'
    marketState?: OpportunityMarketState
    limit: number
    cursor?: string
  }>): unknown | Promise<unknown>
  getDetail(id: string): unknown | null | Promise<unknown | null>
  appendFeedback(input: Readonly<{
    opportunityId: string
    rating: OpportunityFeedbackRating
    createdAt: string
    requestId: string
  }>): unknown | Promise<unknown>
}

export interface WatchlistApiService {
  getDefault(): DefaultWatchlist | Promise<DefaultWatchlist>
  validate(symbol: string): Promise<NewWatchlistItem | WatchlistItem>
  add(symbol: string): Promise<WatchlistItem>
  remove(symbol: string): Promise<void>
  reorder(symbols: readonly string[]): Promise<DefaultWatchlist>
}

export interface PersonalizationApiService {
  getDefault(symbol: string): unknown | Promise<unknown>
  recommend(input: PersonalizationInput): Promise<{ created: boolean; data: unknown }>
}

export interface SingleStockAnalysisApiService {
  get(symbol: string): unknown | Promise<unknown>
}

export interface SingleStockResearchApiService {
  get(symbol: string): unknown | Promise<unknown>
}

class RequestBodyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function toSettingsPayload(rules: ReturnType<typeof loadRuleConfig>): SettingsPayload {
  return {
    ruleVersion: rules.ruleVersion,
    cooldownMinutes: rules.cooldownMinutes,
    enforceFreshness: rules.freshness.enforceGating,
    requireThreeSectors: rules.stage.setupSectors >= 3,
  }
}

export function marketApiPlugin(config: ApiPluginConfig, dependencies: MarketApiDependencies = {}): Plugin {
  const build = dependencies.buildDashboard ?? buildDashboard
  const loadRules = dependencies.loadRuleConfig ?? loadRuleConfig
  const updateRules = dependencies.updateRuleConfig ?? updateRuleConfig
  const maxRequestBodyBytes = dependencies.maxRequestBodyBytes ?? MAX_REQUEST_BODY_BYTES
  const now = dependencies.now ?? Date.now
  const symbolValidationCacheTtlMs = dependencies.symbolValidationCacheTtlMs ?? SYMBOL_VALIDATION_CACHE_MILLISECONDS
  let watchlistService = dependencies.watchlistService
  const getWatchlists = () => {
    watchlistService ??= createWatchlistService(config)
    return watchlistService
  }
  const symbolValidationCache = new Map<string, { expiresAt: number; promise: Promise<NewWatchlistItem | WatchlistItem> }>()
  const validateSymbolCached = (symbol: string): Promise<NewWatchlistItem | WatchlistItem> => {
    const currentTime = now()
    const cached = symbolValidationCache.get(symbol)
    if (cached && cached.expiresAt > currentTime) return cached.promise
    if (cached) symbolValidationCache.delete(symbol)

    for (const [cachedSymbol, entry] of symbolValidationCache) {
      if (entry.expiresAt <= currentTime) symbolValidationCache.delete(cachedSymbol)
    }
    while (symbolValidationCache.size >= MAX_SYMBOL_VALIDATION_CACHE_ENTRIES) {
      const oldest = symbolValidationCache.keys().next().value as string | undefined
      if (!oldest) break
      symbolValidationCache.delete(oldest)
    }
    const promise = Promise.resolve().then(() => getWatchlists().validate(symbol))
    symbolValidationCache.set(symbol, { expiresAt: currentTime + Math.max(1, symbolValidationCacheTtlMs), promise })
    return promise
  }
  let generation = 0
  let cache: { generation: number; expiresAt: number; data: DashboardApiResponse } | undefined
  let pending: { generation: number; promise: Promise<DashboardApiResponse> } | undefined
  let settingsQueue: Promise<void> = Promise.resolve()
  let personalizationService = dependencies.personalizationService
  let personalizationQueue: Promise<void> = Promise.resolve()
  let singleStockAnalysisService = dependencies.singleStockAnalysisService
  let singleStockResearchService = dependencies.singleStockResearchService
  let wheelService = dependencies.wheelService
  let wheelMarketReader = dependencies.wheelMarketReader
  let opportunityRadarService = dependencies.opportunityRadarService
  const opportunityRadarEnabled = dependencies.opportunityRadarEnabled
    ?? config.opportunityRadarEnabled
    ?? false
  const singleStockResearchEnabled = dependencies.singleStockResearchEnabled
    ?? config.singleStockResearchEnabled
    ?? process.env.ENABLE_SINGLE_STOCK_RESEARCH !== 'false'
  const getSingleStockAnalyses = () => {
    singleStockAnalysisService ??= createSingleStockAnalysisService(config, now)
    return singleStockAnalysisService
  }
  const singleStockCacheTtlMs = dependencies.singleStockAnalysisCacheTtlMs ?? SINGLE_STOCK_ANALYSIS_CACHE_MILLISECONDS
  const singleStockCache = new Map<string, { expiresAt: number; promise: Promise<unknown> }>()
  const loadSingleStockCached = (symbol: string): Promise<unknown> => {
    const currentTime = now()
    const cached = singleStockCache.get(symbol)
    if (cached && cached.expiresAt > currentTime) return cached.promise
    if (cached) singleStockCache.delete(symbol)
    for (const [candidate, entry] of singleStockCache) {
      if (entry.expiresAt <= currentTime) singleStockCache.delete(candidate)
    }
    while (singleStockCache.size >= MAX_SINGLE_STOCK_ANALYSIS_CACHE_ENTRIES) {
      const oldest = singleStockCache.keys().next().value as string | undefined
      if (!oldest) break
      singleStockCache.delete(oldest)
    }
    const promise = Promise.resolve().then(() => getSingleStockAnalyses().get(symbol))
    singleStockCache.set(symbol, { expiresAt: currentTime + Math.max(1, singleStockCacheTtlMs), promise })
    return promise
  }
  const getSingleStockResearch = () => {
    if (!singleStockResearchService) singleStockResearchService = createSingleStockResearchService()
    return singleStockResearchService
  }
  let radarCandidateService = dependencies.radarCandidateService
  const getRadarCandidates = () => {
    radarCandidateService ??= createSqliteRadarCandidateService(getSignalDatabase(), async (symbol) => {
      if (!config.alpacaKeyId || !config.alpacaSecretKey) return undefined
      const provider = new AlpacaProvider({
        keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey,
      })
      const end = new Date(Date.now() - ((15 * 60 * 1_000) + 60_000))
      const start = new Date(end.getTime() - 180 * 86_400_000)
      try {
        const result = await provider.getBars([symbol], '1Day', start, end)
        const bars = result.data?.[symbol]
        if (!bars || bars.length === 0) return undefined
        return bars.map((bar: { timestamp: string; close: number }) => ({
          date: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(bar.timestamp)),
          close: bar.close,
        }))
      } catch { return undefined }
    })
    return radarCandidateService
  }
  let radarCommitmentService = dependencies.radarCommitmentService
  const getRadarCommitments = () => {
    radarCommitmentService ??= createSqliteRadarCommitmentService(getSignalDatabase())
    return radarCommitmentService
  }
  const getWheelService = () => {
    wheelService ??= new WheelService(new SqliteWheelRepository(getSignalDatabase()), () => new Date(now()))
    return wheelService
  }
  const getWheelMarketReader = () => {
    wheelMarketReader ??= new AlpacaWheelReader({
      keyId: config.alpacaPaperKeyId ?? config.alpacaKeyId,
      secretKey: config.alpacaPaperSecretKey ?? config.alpacaSecretKey,
    })
    return wheelMarketReader
  }
  const getOpportunityRadar = () => {
    opportunityRadarService ??= createOpportunityRadarService(config)
    return opportunityRadarService
  }

  const load = async () => {
    await settingsQueue
    const requestedGeneration = generation
    if (cache && cache.generation === requestedGeneration && cache.expiresAt > now()) return cache.data
    if (pending?.generation === requestedGeneration) return pending.promise

    const promise = build(config).then((data) => {
      if (generation === requestedGeneration) {
        cache = { generation: requestedGeneration, expiresAt: now() + CACHE_MILLISECONDS, data }
      }
      return data
    }).finally(() => {
      if (pending?.promise === promise) pending = undefined
    })
    pending = { generation: requestedGeneration, promise }
    return promise
  }

  const applySettings = (patchPromise: Promise<RuleConfigPatch>): Promise<RuleConfig> => {
    const operation = settingsQueue.then(async () => {
      const patch = await patchPromise
      generation += 1
      cache = undefined
      const oldBuild = pending?.promise
      if (oldBuild) await oldBuild.catch(() => undefined)
      return updateRules(patch)
    })
    settingsQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  const getPersonalization = () => {
    personalizationService ??= createPersonalizationService(load, loadRules, now)
    return personalizationService
  }

  const generateRecommendation = (input: PersonalizationInput) => {
    const operation = personalizationQueue.then(() => getPersonalization().recommend(input))
    personalizationQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  return {
    name: 'market-signal-radar-api',
    configureServer(server) {
      server.middlewares.use('/api/opportunities', async (request, response) => {
        if (!opportunityRadarEnabled) {
          writeApiError(response, 404, 'FEATURE_DISABLED', '机会雷达功能已关闭')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const route = parseOpportunityRoute(request.url)
          const service = getOpportunityRadar()
          if (route.kind === 'STATUS') {
            if (request.method !== 'GET') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '机会雷达状态只支持 GET 请求')
              return
            }
            writeJson(response, 200, { success: true, data: await service.getStatus(new Date(now()).toISOString()) })
            return
          }
          if (route.kind === 'LIST') {
            if (request.method !== 'GET') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '机会列表只支持 GET 请求')
              return
            }
            writeJson(response, 200, { success: true, data: await service.list(route.query) })
            return
          }
          if (route.kind === 'DETAIL') {
            if (request.method !== 'GET') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '机会详情只支持 GET 请求')
              return
            }
            const detail = await service.getDetail(route.id)
            if (detail === null || detail === undefined) {
              writeApiError(response, 404, 'NOT_FOUND', '机会不存在')
              return
            }
            writeJson(response, 200, { success: true, data: detail })
            return
          }
          if (request.method !== 'POST') {
            writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '机会反馈只支持 POST 请求')
            return
          }
          const mutationError = validateMutationRequest(request)
          if (mutationError) {
            writeApiError(response, mutationError.status, mutationError.code, mutationError.message)
            return
          }
          const payload = parseOpportunityFeedback(await readJsonBody(request, maxRequestBodyBytes))
          const result = await service.appendFeedback(Object.freeze({
            opportunityId: route.id,
            requestId: payload.requestId,
            rating: payload.rating,
            createdAt: new Date(now()).toISOString(),
          }))
          const inserted = isPlainObject(result) && result.inserted === false ? false : true
          writeJson(response, inserted ? 201 : 200, { success: true, data: result })
        } catch (error) {
          writeOpportunityRadarError(response, error)
        }
      })

      server.middlewares.use('/api/single-stock-research', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const symbol = parseResearchPathSymbol(request.url)
          if (!singleStockResearchEnabled) {
            writeApiError(response, 404, 'FEATURE_DISABLED', '单股研究功能已关闭')
            return
          }
          writeJson(response, 200, { success: true, data: await getSingleStockResearch().get(symbol) })
        } catch (error) {
          writeSingleStockResearchError(response, error)
        }
      })

      server.middlewares.use('/api/single-stock-analyses', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const symbol = parseAnalysisPathSymbol(request.url)
          writeJson(response, 200, { success: true, data: await loadSingleStockCached(symbol) })
        } catch (error) {
          writeSingleStockAnalysisError(response, error)
        }
      })

      server.middlewares.use('/api/radar/candidates', async (request, response) => {
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const candidates = getRadarCandidates()
          const ignoreRoute = parseRadarIgnoreRoute(request.url)

          const detailSymbol = parseRadarDetailRoute(request.url)
          if (detailSymbol) {
            if (request.method !== 'GET') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '候选详情只支持 GET 请求')
              return
            }
            const detail = await candidates.detail(detailSymbol)
            if (!detail) {
              writeApiError(response, 404, 'NOT_FOUND', '该标的不在最近一次名单里')
              return
            }
            // 行情读不到时给 null 而不是省略字段：前端要能分清「没取到」和「忘了给」
            const closes = candidates.closes ? await candidates.closes(detailSymbol) : undefined
            writeJson(response, 200, {
              success: true,
              data: { ...(detail as Record<string, unknown>), closes: closes ?? null },
            })
            return
          }

          if (ignoreRoute) {
            if (request.method !== 'POST' && request.method !== 'DELETE') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '忽略只支持 POST 或 DELETE')
              return
            }
            if (request.method === 'POST') {
              const guardError = validateMutationRequest(request)
              if (guardError) {
                writeApiError(response, guardError.status, guardError.code, guardError.message)
                return
              }
              await candidates.ignore(ignoreRoute.symbol, new Date(now()).toISOString())
            } else {
              await candidates.unignore(ignoreRoute.symbol)
            }
            writeJson(response, 200, { success: true, data: { ignoredSymbols: await candidates.listIgnored() } })
            return
          }

          if (request.method !== 'GET') {
            writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '候选名单只支持 GET 请求')
            return
          }
          if (!hasExactMountedPath(request.url)) {
            writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
            return
          }
          writeJson(response, 200, { success: true, data: {
            // 显式 null：靠 JSON 丢掉 undefined 键，前端就分不清「没跑过」和「字段忘了给」
            snapshot: (await candidates.latest()) ?? null,
            forwardSessions: await candidates.countSessions(),
            ignoredSymbols: await candidates.listIgnored(),
            scorecard: {
              ...(await candidates.scorecard(easternSessionDate(new Date(now())))) as Record<string, unknown>,
              minimumIndependentPeriods: MINIMUM_INDEPENDENT_PERIODS,
            },
            researchBoundary: RADAR_CANDIDATE_BOUNDARY,
          } })
        } catch (error) {
          if (error instanceof RequestBodyError) {
            writeApiError(response, error.status, 'INVALID_REQUEST', error.message)
            return
          }
          writeApiError(response, 500, 'INTERNAL_ERROR', '读取候选名单失败，请稍后重试')
        }
      })

      server.middlewares.use('/api/radar/commitments', async (request, response) => {
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const route = parseRadarCommitmentRoute(request.url, request.method)
          const commitments = getRadarCommitments()
          const instant = new Date(now())
          const latestSessionDate = easternSessionDate(instant)

          if (route.kind === 'LIST') {
            if (request.method !== 'GET') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '承诺列表只支持 GET 请求')
              return
            }
            writeJson(response, 200, { success: true, data: {
              commitments: await commitments.list({
                ...(route.status === undefined ? {} : { status: route.status }),
                asOf: latestSessionDate,
              }),
              researchBoundary: RADAR_RESEARCH_BOUNDARY,
            } })
            return
          }

          if (request.method !== 'POST') {
            writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '承诺写入只支持 POST 请求')
            return
          }
          const guardError = validateMutationRequest(request)
          if (guardError) {
            writeApiError(response, guardError.status, guardError.code, guardError.message)
            return
          }
          const body = await readJsonBody(request, maxRequestBodyBytes)

          if (route.kind === 'CREATE') {
            const input = parseCreateCommitment(body, {
              detector: 'rank-v1',
              detectorVersion: RANK_RULE_VERSION,
              committedAt: instant.toISOString(),
              latestSessionDate,
            })
            await commitments.create(input)
            const created = await findRadarCommitment(commitments, input.id, latestSessionDate)
            if (!created) {
              writeApiError(response, 500, 'INTERNAL_ERROR', '承诺已写入但读回失败')
              return
            }
            writeJson(response, 201, { success: true, data: created })
            return
          }

          if (route.kind === 'ADDS') {
            await commitments.recordAdd(parseCommitmentAdd(body, {
              commitmentId: route.id,
              occurredAt: instant.toISOString(),
              latestSessionDate,
            }))
            const added = await findRadarCommitment(commitments, route.id, latestSessionDate)
            if (!added) {
              writeApiError(response, 404, 'NOT_FOUND', '承诺不存在')
              return
            }
            writeJson(response, 201, { success: true, data: added })
            return
          }

          await commitments.appendEvent(parseAppendEvent(body, {
            commitmentId: route.id,
            occurredAt: instant.toISOString(),
            latestSessionDate,
          }))
          const updated = await findRadarCommitment(commitments, route.id, latestSessionDate)
          if (!updated) {
            writeApiError(response, 404, 'NOT_FOUND', '承诺不存在')
            return
          }
          writeJson(response, 201, { success: true, data: updated })
        } catch (error) {
          writeRadarCommitmentError(response, error)
        }
      })

      server.middlewares.use('/api/personalization/recommendations', async (request, response) => {
        if (request.method !== 'POST') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 POST 请求')
          return
        }
        if (!hasExactMountedPath(request.url)) {
          writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
          return
        }
        const guardError = validateMutationRequest(request)
        if (guardError) {
          writeApiError(response, guardError.status, guardError.code, guardError.message)
          return
        }
        try {
          const input = parsePersonalizationPayload(await readJsonBody(request, maxRequestBodyBytes))
          const result = await generateRecommendation(input)
          writeJson(response, result.created ? 201 : 200, { success: true, data: result.data })
        } catch (error) {
          writePersonalizationError(response, error)
        }
      })

      server.middlewares.use('/api/personalization/default', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const parsed = new URL(request.url ?? '/', 'http://local.invalid')
          if (parsed.pathname !== '/' || [...parsed.searchParams.keys()].some((key) => key !== 'symbol')
            || parsed.searchParams.getAll('symbol').length !== 1) {
            throw new RequestBodyError(400, '请求只能包含一个 symbol 参数')
          }
          const symbol = normalizeMarketSymbol(parsed.searchParams.get('symbol') ?? '')
          writeJson(response, 200, { success: true, data: await getPersonalization().getDefault(symbol) })
        } catch (error) {
          writePersonalizationError(response, error)
        }
      })

      server.middlewares.use('/api/wheel/workspace', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const parsed = new URL(request.url ?? '/', 'http://local.invalid')
          if (parsed.pathname !== '/' || parsed.searchParams.getAll('symbol').length !== 1
            || parsed.searchParams.getAll('limit').length > 1
            || [...parsed.searchParams.keys()].some((key) => key !== 'symbol' && key !== 'limit')) {
            throw new RequestBodyError(400, 'Wheel 查询必须包含一个 symbol，可选 limit')
          }
          const symbol = normalizeMarketSymbol(parsed.searchParams.get('symbol') ?? '')
          const rawLimit = parsed.searchParams.get('limit') ?? '20'
          if (!/^\d+$/.test(rawLimit)) throw new RequestBodyError(400, 'limit 必须是 1–100 的整数')
          const limit = Number(rawLimit)
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RequestBodyError(400, 'limit 必须是 1–100 的整数')
          writeJson(response, 200, { success: true, data: getWheelService().getWorkspace(symbol, limit) })
        } catch (error) {
          writeWheelError(response, error)
        }
      })

      server.middlewares.use('/api/wheel/market/status', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const routeError = validateExactReadPath(request.url, '状态')
        if (routeError) {
          writeApiError(response, routeError.status, routeError.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', routeError.message)
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        writeJson(response, 200, { success: true, data: getWheelMarketReader().getStatus() })
      })

      server.middlewares.use('/api/wheel/market/account', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const routeError = validateExactReadPath(request.url, '账户')
        if (routeError) {
          writeApiError(response, routeError.status, routeError.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', routeError.message)
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          writeJson(response, 200, { success: true, data: await getWheelMarketReader().getAccount() })
        } catch (error) {
          writeWheelMarketError(response, error)
        }
      })

      server.middlewares.use('/api/wheel/market/options', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const query = parseWheelMarketOptionsQuery(request.url)
          writeJson(response, 200, { success: true, data: await getWheelMarketReader().getOptions(query) })
        } catch (error) {
          writeWheelMarketError(response, error)
        }
      })

      server.middlewares.use('/api/wheel/settings', async (request, response) => {
        if (request.method !== 'PUT') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 PUT 请求')
          return
        }
        if (!hasExactMountedPath(request.url)) {
          writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
          return
        }
        const guardError = validateMutationRequest(request)
        if (guardError) {
          writeApiError(response, guardError.status, guardError.code, guardError.message)
          return
        }
        try {
          const payload = parseWheelSettingsPayload(await readJsonBody(request, maxRequestBodyBytes))
          writeJson(response, 200, { success: true, data: getWheelService().saveSettings(payload) })
        } catch (error) {
          writeWheelError(response, error)
        }
      })

      server.middlewares.use('/api/wheel/positions', async (request, response) => {
        if (request.method !== 'POST') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 POST 请求')
          return
        }
        if (!hasExactMountedPath(request.url)) {
          writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
          return
        }
        const guardError = validateMutationRequest(request)
        if (guardError) {
          writeApiError(response, guardError.status, guardError.code, guardError.message)
          return
        }
        try {
          const service = getWheelService()
          if (!service.createCycleAndLeg) {
            writeApiError(response, 501, 'NOT_IMPLEMENTED', 'Wheel 原子开仓接口不可用')
            return
          }
          const payload = parseWheelPositionPayload(await readJsonBody(request, maxRequestBodyBytes))
          writeJson(response, 201, { success: true, data: service.createCycleAndLeg(payload.cycle, payload.leg) })
        } catch (error) {
          writeWheelError(response, error)
        }
      })

      server.middlewares.use('/api/wheel/cycles', async (request, response) => {
        if (request.method === 'POST' && request.url?.includes('/legs')) {
          const cycleId = parseWheelPathId(request.url, '周期')
          if (!cycleId) {
            writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
            return
          }
          const guardError = validateMutationRequest(request)
          if (guardError) {
            writeApiError(response, guardError.status, guardError.code, guardError.message)
            return
          }
          try {
            const payload = parseWheelLegPayload(await readJsonBody(request, maxRequestBodyBytes))
            writeJson(response, 201, { success: true, data: getWheelService().createLeg(cycleId, payload) })
          } catch (error) {
            writeWheelError(response, error)
          }
          return
        }
        if (request.method === 'POST' && hasExactMountedPath(request.url)) {
          const guardError = validateMutationRequest(request)
          if (guardError) {
            writeApiError(response, guardError.status, guardError.code, guardError.message)
            return
          }
          try {
            const payload = parseWheelCyclePayload(await readJsonBody(request, maxRequestBodyBytes))
            writeJson(response, 201, { success: true, data: getWheelService().createCycle(payload) })
          } catch (error) {
            writeWheelError(response, error)
          }
          return
        }
        if (request.method !== 'POST') writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 POST 请求')
        else writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
      })

      server.middlewares.use('/api/wheel/legs', async (request, response) => {
        try {
          const route = parseWheelLegSubresource(request.url)
          if (route.resource === 'events') {
            if (request.method !== 'POST') {
              writeApiError(response, 405, 'METHOD_NOT_ALLOWED', 'Wheel 事件只支持 POST 请求')
              return
            }
            if (route.search) throw new RequestBodyError(400, 'Wheel 事件路径不能包含查询参数')
            const guardError = validateMutationRequest(request)
            if (guardError) {
              writeApiError(response, guardError.status, guardError.code, guardError.message)
              return
            }
            const payload = parseWheelEventPayload(await readJsonBody(request, maxRequestBodyBytes))
            writeJson(response, 200, { success: true, data: getWheelService().recordEvent(route.legId, payload) })
            return
          }
          if (request.method === 'GET') {
            const originError = validateSettingsOrigin(request)
            if (originError) {
              writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
              return
            }
            const limit = parseWheelObservationLimit(route.searchParams)
            const observations = Object.freeze(getWheelService().getObservations(route.legId, limit).map(publicWheelObservation))
            writeJson(response, 200, { success: true, data: Object.freeze({ observations }) })
            return
          }
          if (request.method === 'POST') {
            if (route.search) throw new RequestBodyError(400, '新增 Wheel 观察不能包含查询参数')
            const guardError = validateMutationRequest(request)
            if (guardError) {
              writeApiError(response, guardError.status, guardError.code, guardError.message)
              return
            }
            const payload = parseWheelObservationPayload(await readJsonBody(request, maxRequestBodyBytes))
            const result = getWheelService().recordObservation(route.legId, payload)
            writeJson(response, result.created ? 201 : 200, { success: true, data: publicWheelObservation(result.observation) })
            return
          }
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', 'Wheel 观察只支持 GET 或 POST 请求')
        } catch (error) {
          writeWheelError(response, error)
        }
      })

      server.middlewares.use('/api/symbols/validate', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          const validateUrl = new URL(request.url ?? '/', 'http://local.invalid')
          if (validateUrl.pathname !== '/' || [...validateUrl.searchParams.keys()].some((key) => key !== 'symbol')
            || validateUrl.searchParams.getAll('symbol').length !== 1) {
            writeApiError(response, 400, 'INVALID_REQUEST', '验证请求只能包含一个 symbol 参数', 'symbol')
            return
          }
          const rawSymbol = validateUrl.searchParams.get('symbol') ?? ''
          const symbol = normalizeMarketSymbol(rawSymbol)
          writeJson(response, 200, { success: true, data: await validateSymbolCached(symbol) })
        } catch (error) {
          writeWatchlistError(response, error)
        }
      })

      server.middlewares.use('/api/watchlists/default/order', async (request, response) => {
        if (request.method !== 'PUT') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 PUT 请求')
          return
        }
        if (!hasExactMountedPath(request.url)) {
          writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
          return
        }
        const guardError = validateMutationRequest(request)
        if (guardError) {
          writeApiError(response, guardError.status, guardError.code, guardError.message)
          return
        }
        try {
          const payload = parseOrderPayload(await readJsonBody(request, maxRequestBodyBytes))
          writeJson(response, 200, { success: true, data: await getWatchlists().reorder(payload.symbols) })
        } catch (error) {
          writeWatchlistError(response, error)
        }
      })

      server.middlewares.use('/api/watchlists/default/items', async (request, response) => {
        if (request.method === 'POST') {
          if (!hasExactMountedPath(request.url)) {
            writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
            return
          }
          const guardError = validateMutationRequest(request)
          if (guardError) {
            writeApiError(response, guardError.status, guardError.code, guardError.message)
            return
          }
          try {
            const payload = parseSymbolPayload(await readJsonBody(request, maxRequestBodyBytes))
            writeJson(response, 201, { success: true, data: await getWatchlists().add(payload.symbol) })
          } catch (error) {
            writeWatchlistError(response, error)
          }
          return
        }

        if (request.method === 'DELETE') {
          const originError = validateSettingsOrigin(request)
          if (originError) {
            writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
            return
          }
          try {
            const symbol = parsePathSymbol(request.url)
            await assertEmptyBody(request, maxRequestBodyBytes)
            await getWatchlists().remove(symbol)
            writeJson(response, 200, { success: true, data: await getWatchlists().getDefault() })
          } catch (error) {
            writeWatchlistError(response, error)
          }
          return
        }

        writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 POST 或 DELETE 请求')
      })

      server.middlewares.use('/api/watchlists/default', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        if (!hasExactMountedPath(request.url)) {
          writeApiError(response, 404, 'NOT_FOUND', '接口不存在')
          return
        }
        writeJson(response, 200, { success: true, data: await getWatchlists().getDefault() })
      })

      // FRED 两条序列日更一次，DTB3 全量约 5 秒，缓存 6 小时；有失败则不缓存。
      let dipFredCache: { expiresAt: number; promise: ReturnType<typeof loadDipFred> } | undefined
      const loadDipFred = () => {
        const fred = new FredProvider(config.fredApiKey)
        return Promise.allSettled([fred.getSeries('DTB3', '1985-01-01'), fred.getSeries('NASDAQ100', '1986-01-01')])
      }
      server.middlewares.use('/api/dip', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        if (!dipFredCache || dipFredCache.expiresAt < Date.now()) dipFredCache = { expiresAt: Date.now() + 6 * 3_600_000, promise: loadDipFred() }
        const fredPromise = dipFredCache.promise
        const provider = new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey })
        // Alpaca SIP 日线最早到 2016 年；前 252 根用于 52 周高点，回测实际从 2017 年开始。
        const result = await provider.getBars([...DIP_SYMBOLS], '1Day', new Date('2016-01-01T00:00:00Z'), new Date(Date.now() - 16 * 60_000))
        if (!result.status.ok || !result.data) {
          writeApiError(response, 503, 'MARKET_DATA_UNAVAILABLE', `行情不可用：${result.status.message}`)
          return
        }
        // 利率与长历史都是旁路：失败只降级对应部分，页面会明示（利率按 0 计 / 长历史缺失）。
        const [cashRates, ndx] = await fredPromise
        if (cashRates.status === 'rejected' || ndx.status === 'rejected') dipFredCache = undefined
        try {
          writeJson(response, 200, { success: true, data: buildDipReport(result.data, {
            ...(cashRates.status === 'fulfilled' ? { cashRates: cashRates.value } : {}),
            ...(ndx.status === 'fulfilled' ? { ndx: ndx.value } : { longHistoryError: ndx.reason instanceof Error ? ndx.reason.message : 'FRED 不可用' }),
          }) })
        } catch (error) {
          writeApiError(response, 503, 'INSUFFICIENT_HISTORY', error instanceof Error ? error.message : '历史数据不足')
        }
      })

      // 「我的定投」：子路径先注册，/api/plan 本身只接受精确路径。
      const planRepository = () => new SqliteDcaPlanRepository(getSignalDatabase())
      const planWrite = async (
        request: import('node:http').IncomingMessage,
        response: import('node:http').ServerResponse,
        action: (body: unknown) => void,
      ) => {
        if (request.method !== 'POST') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 POST 请求')
          return
        }
        const originError = validateSettingsOrigin(request)
        if (originError) {
          writeApiError(response, 403, 'ORIGIN_FORBIDDEN', originError)
          return
        }
        try {
          action(await readJsonBody(request, 4_096))
          writeJson(response, 200, { success: true })
        } catch (error) {
          const status = error instanceof RequestBodyError ? error.status : 400
          writeApiError(response, status, 'PLAN_INVALID', error instanceof Error ? error.message : '请求无效')
        }
      }
      server.middlewares.use('/api/plan/settings', (request, response) => planWrite(request, response, (body) => {
        const { monthlyAmount, weights } = (body ?? {}) as { monthlyAmount?: unknown; weights?: unknown }
        if (typeof monthlyAmount !== 'number' || !Number.isFinite(monthlyAmount) || monthlyAmount <= 0 || monthlyAmount > 1_000_000) {
          throw new Error('每月金额必须在 0 到 1,000,000 之间')
        }
        planRepository().save(Math.round(monthlyAmount * 100) / 100, normalizeWeights(weights), new Date())
      }))
      server.middlewares.use('/api/plan/log', (request, response) => planWrite(request, response, () => {
        const repository = planRepository()
        const plan = repository.current()
        if (!plan) throw new Error('还没有保存定投配置')
        // 只能记本月：纪律记录不补记过去，也不预记未来。
        if (!repository.record(easternSessionDate().slice(0, 7), plan, new Date())) throw new Error('本月已经记录过')
      }))
      server.middlewares.use('/api/plan', async (request, response) => {
        if (request.method !== 'GET' || !hasExactMountedPath(request.url)) {
          writeApiError(response, request.method !== 'GET' ? 405 : 404, request.method !== 'GET' ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND', request.method !== 'GET' ? '只支持 GET 请求' : '接口不存在')
          return
        }
        try {
          const alpaca = new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey })
          writeJson(response, 200, { success: true, data: await buildPlanReport(planRepository(), alpaca, new FredProvider(config.fredApiKey)) })
        } catch (error) {
          writeApiError(response, 503, 'PLAN_UNAVAILABLE', error instanceof Error ? error.message : '我的定投不可用')
        }
      })

      server.middlewares.use('/api/rotation', async (request, response) => {
        if (request.method !== 'GET') {
          writeApiError(response, 405, 'METHOD_NOT_ALLOWED', '只支持 GET 请求')
          return
        }
        try {
          const bars = await loadRotationBars(new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey }))
          writeJson(response, 200, { success: true, data: buildRotationReport(new SqliteRotationRepository(getSignalDatabase()), bars) })
        } catch (error) {
          writeApiError(response, 503, 'ROTATION_UNAVAILABLE', error instanceof Error ? error.message : '行业轮动账本不可用')
        }
      })

      server.middlewares.use('/api/dashboard', async (request, response) => {
        if (request.method !== 'GET') {
          writeJson(response, 405, { success: false, error: '只支持 GET 请求' })
          return
        }

        try {
          writeJson(response, 200, await load())
        } catch (error) {
          const payload: DashboardApiError = error instanceof CoreDataUnavailableError
            ? { success: false, error: error.message, providers: error.providers }
            : { success: false, error: '生成市场看板数据失败' }
          writeJson(response, 503, payload)
        }
      })

      server.middlewares.use('/api/settings', async (request, response) => {
        if (request.method === 'GET') {
          await settingsQueue
          writeJson(response, 200, { success: true, settings: toSettingsPayload(loadRules()) })
          return
        }

        if (request.method === 'PUT') {
          const originError = validateSettingsOrigin(request)
          if (originError) {
            writeJson(response, 403, { success: false, error: originError })
            return
          }

          try {
            // Enqueue immediately so dashboard reads cannot slip past while the body is being parsed.
            const patch = readJsonBody(request, maxRequestBodyBytes).then(parseRuleConfigPatch)
            const updated = await applySettings(patch)
            writeJson(response, 200, { success: true, settings: toSettingsPayload(updated) })
          } catch (error) {
            const status = error instanceof RequestBodyError ? error.status : 400
            const message = error instanceof RequestBodyError || error instanceof RuleConfigPatchError
              ? error.message
              : '设置保存失败，请稍后重试'
            writeJson(response, status, { success: false, error: message })
          }
          return
        }

        writeJson(response, 405, { success: false, error: '只支持 GET 或 PUT 请求' })
      })
    },
  }
}

function hasExactMountedPath(url: string | undefined): boolean {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  return parsed.pathname === '/' && parsed.search === ''
}

const OPPORTUNITY_MARKET_STATES = new Set([
  'PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING',
])

type OpportunityRoute =
  | Readonly<{ kind: 'STATUS' }>
  | Readonly<{ kind: 'LIST'; query: Readonly<{ lifecycle: 'ACTIVE' | 'CLOSED'; marketState?: OpportunityMarketState; limit: number; cursor?: string }> }>
  | Readonly<{ kind: 'DETAIL'; id: string }>
  | Readonly<{ kind: 'FEEDBACK'; id: string }>

function parseOpportunityRoute(url: string | undefined): OpportunityRoute {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.hash) throw new RequestBodyError(400, '机会雷达请求不能包含片段')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 0) return Object.freeze({ kind: 'LIST', query: parseOpportunityListQuery(parsed.searchParams) })
  if (segments.length === 1 && segments[0] === 'status') {
    if (parsed.search) throw new RequestBodyError(400, '机会雷达状态不能包含查询参数')
    return Object.freeze({ kind: 'STATUS' })
  }
  if (segments.length === 1) {
    if (parsed.search) throw new RequestBodyError(400, '机会详情不能包含查询参数')
    return Object.freeze({ kind: 'DETAIL', id: parseOpportunityId(segments[0] ?? '') })
  }
  if (segments.length === 2 && segments[1] === 'feedback') {
    if (parsed.search) throw new RequestBodyError(400, '机会反馈不能包含查询参数')
    return Object.freeze({ kind: 'FEEDBACK', id: parseOpportunityId(segments[0] ?? '') })
  }
  throw new RequestBodyError(404, '机会雷达接口不存在')
}

function parseOpportunityListQuery(searchParams: URLSearchParams): Readonly<{
  lifecycle: 'ACTIVE' | 'CLOSED'
  marketState?: OpportunityMarketState
  limit: number
  cursor?: string
}> {
  const allowed = ['lifecycle', 'marketState', 'limit', 'cursor'] as const
  if ([...searchParams.keys()].some((key) => !allowed.includes(key as typeof allowed[number]))
    || allowed.some((key) => searchParams.getAll(key).length > 1)) {
    throw new RequestBodyError(400, '机会列表包含未知或重复查询参数')
  }
  const lifecycle = searchParams.get('lifecycle')
  if (lifecycle !== null && lifecycle !== 'ACTIVE' && lifecycle !== 'CLOSED') {
    throw new RequestBodyError(400, 'lifecycle 只支持 ACTIVE 或 CLOSED')
  }
  const marketState = searchParams.get('marketState')
  if (marketState !== null && !OPPORTUNITY_MARKET_STATES.has(marketState)) throw new RequestBodyError(400, 'marketState 无效')
  const rawLimit = searchParams.get('limit') ?? '20'
  if (!/^\d+$/.test(rawLimit)) throw new RequestBodyError(400, 'limit 必须是 1–100 的整数')
  const limit = Number(rawLimit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RequestBodyError(400, 'limit 必须是 1–100 的整数')
  const cursor = searchParams.get('cursor')
  if (cursor !== null && !/^[A-Za-z0-9_-]{4,512}$/.test(cursor)) throw new RequestBodyError(400, 'cursor 无效')
  return Object.freeze({
    lifecycle: lifecycle ?? 'ACTIVE',
    ...(marketState === null ? {} : { marketState: marketState as OpportunityMarketState }),
    limit,
    ...(cursor === null ? {} : { cursor }),
  })
}

function parseOpportunityId(raw: string): string {
  let decoded: string
  try { decoded = decodeURIComponent(raw) } catch { throw new RequestBodyError(400, '机会 ID 无效') }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(decoded)) throw new RequestBodyError(400, '机会 ID 无效')
  return decoded
}

function parseOpportunityFeedback(value: unknown): Readonly<{
  requestId: string
  rating: OpportunityFeedbackRating
}> {
  if (!isPlainObject(value) || !hasExactKeys(value, ['requestId', 'rating'])
    || typeof value.requestId !== 'string' || typeof value.rating !== 'string') {
    throw new RequestBodyError(400, '反馈必须且只能包含 requestId 和 rating')
  }
  if (!UUID_PATTERN.test(value.requestId)) throw new RequestBodyError(400, 'requestId 必须是有效 UUID')
  if (value.rating !== 'USEFUL' && value.rating !== 'NOISY' && value.rating !== 'MISLEADING') {
    throw new RequestBodyError(400, 'rating 必须是 USEFUL、NOISY 或 MISLEADING')
  }
  return Object.freeze({ requestId: value.requestId.toLowerCase(), rating: value.rating })
}

function createWatchlistService(config: ApiPluginConfig): WatchlistService {
  const metadataProvider = new MassiveProvider(config.massiveApiKey)
  const quoteProvider = new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey })
  return new WatchlistService(
    new SqliteWatchlistRepository(getSignalDatabase()),
    (symbol) => validateEtfSymbol(symbol, async (candidate) => (await metadataProvider.getTickerMetadata(candidate)).data),
    async (symbols) => {
      const end = new Date()
      const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000)
      const result = await quoteProvider.getBars(symbols, '5Min', start, end)
      if (!result.status.ok || !result.data) throw new Error('自选行情暂不可用')
      return buildWatchlistQuotes(result.data, end)
    },
  )
}

function createOpportunityRadarService(config: ApiPluginConfig): OpportunityRadarService {
  const configuredPath = config.opportunityDbPath?.trim()
  const database = openSignalDatabase(configuredPath || undefined)
  return new OpportunityRadarService(new SqliteOpportunityRepository(database))
}

function createPersonalizationService(
  getOfficialDashboard: () => Promise<DashboardApiResponse>,
  getRules: () => RuleConfig,
  now: () => number,
): PersonalizationService {
  const database = getSignalDatabase()
  return new PersonalizationService(
    new SqlitePersonalizationRepository(database),
    new SqliteWatchlistRepository(database),
    getOfficialDashboard,
    getRules,
    () => new Date(now()),
  )
}

function createSingleStockAnalysisService(config: ApiPluginConfig, now: () => number): SingleStockAnalysisService {
  const database = getSignalDatabase()
  const provider = new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey })
  return new SingleStockAnalysisService(
    new SqliteWatchlistRepository(database),
    new SqliteSingleStockProfileRepository(database),
    (symbols, start, end) => provider.getBars(symbols, '1Day', start, end),
    () => new Date(now()),
    createFinancialSafetyDependency(),
    new SqlitePersonalizationRepository(database),
  )
}

/**
 * Financial safety needs an identifiable SEC User-Agent. Without SEC_USER_AGENT the
 * dependency is omitted and the panel reports "not checked" — never a silent pass.
 */
function createFinancialSafetyDependency() {
  const userAgent = process.env.SEC_USER_AGENT
  try {
    return {
      lookup: createCikLookup(userAgent),
      provider: new SecXbrlProvider({ userAgent }),
    }
  } catch {
    return undefined
  }
}

function createSingleStockResearchService(): SingleStockResearchApiService {
  return createSqliteSingleStockResearchService(getSignalDatabase())
}

export function createSqliteSingleStockResearchService(
  database: ReturnType<typeof getSignalDatabase>,
): SingleStockResearchApiService {
  const watchlists = new SqliteWatchlistRepository(database)
  const repository = new SqliteSingleStockResearchRepository(database)
  return Object.freeze({
    get: (input: string) => {
      let symbol: string
      try { symbol = normalizeMarketSymbol(input) } catch {
        throw Object.assign(new Error('invalid symbol'), { code: 'INVALID_SYMBOL' })
      }
      const item = watchlists.findItem(symbol)
      if (!item) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' })
      if (item.assetType !== 'SINGLE_STOCK') throw Object.assign(new Error('unsupported asset'), { code: 'UNSUPPORTED_ASSET' })

      const observations = repository.listObservations({ symbol, ruleVersion: RESEARCH_RULE_VERSION, limit: 10_000 })
      const symbolOutcomes = repository.listOutcomesForObservationIds(observations.map(({ id }) => id))
      const groupedOutcomes = new Map<number, readonly ResearchOutcome[]>()
      for (const outcome of symbolOutcomes) {
        groupedOutcomes.set(outcome.observationId, Object.freeze([
          ...(groupedOutcomes.get(outcome.observationId) ?? []), outcome,
        ]))
      }
      const outcomesByObservation = new Map(observations.map((observation) => [
        observation.id,
        groupedOutcomes.get(observation.id) ?? Object.freeze([]),
      ]))
      const samples = matureSamples(observations, outcomesByObservation)
      const summary = summarizeSingleStockResearch({ symbol, ruleVersion: RESEARCH_RULE_VERSION, samples })
      const allOutcomes = [...outcomesByObservation.values()].flat()
      const matured5d = allOutcomes.filter((outcome) => outcome.horizon === 5 && outcome.status === 'RESOLVED').length
      const matured20d = allOutcomes.filter((outcome) => outcome.horizon === 20 && outcome.status === 'RESOLVED').length
      const oldest = observations.at(-1)
      const latest = observations.at(0)
      return Object.freeze({
        symbol,
        researchStatus: 'RESEARCHING' as const,
        ruleValidationStatus: 'UNVALIDATED' as const,
        ruleVersion: RESEARCH_RULE_VERSION,
        methodVersion: OUTCOME_METHOD_VERSION,
        coverage: Object.freeze({
          observations: observations.length,
          matured5d,
          matured20d,
          pending5d: observations.length - matured5d,
          pending20d: observations.length - matured20d,
          firstAt: oldest?.observedAt ?? null,
          lastAt: latest?.observedAt ?? null,
        }),
        latestObservations: Object.freeze(observations.slice(0, 40).map((observation) => publicResearchObservation(
          observation,
          outcomesByObservation.get(observation.id) ?? [],
        ))),
        summaries: Object.freeze({
          horizons: Object.freeze(summary.horizons.map(mapSummaryHorizon)),
          regimes: Object.freeze(summary.regimes.map(mapSummaryHorizon)),
          sensitivity: Object.freeze(summary.sensitivity.map(mapSummaryHorizon)),
        }),
      })
    },
  })
}

function publicResearchObservation(observation: ResearchObservation, outcomes: readonly ResearchOutcome[]) {
  const outcome = (horizon: 5 | 20) => {
    const found = outcomes.find((candidate) => candidate.horizon === horizon && candidate.status === 'RESOLVED')
    if (!found || !found.resolvedAt || !found.resolvedSessionDate || found.stockReturnPct === null
      || found.spyReturnPct === null || found.excessReturnPct === null) return null
    return Object.freeze({
      resolvedAt: found.resolvedAt,
      resolvedSessionDate: found.resolvedSessionDate,
      stockReturnPct: found.stockReturnPct,
      spyReturnPct: found.spyReturnPct,
      excessReturnPct: found.excessReturnPct,
    })
  }
  return Object.freeze({
    id: observation.id,
    observedSessionDate: observation.observedSessionDate,
    observedAt: observation.observedAt,
    marketDataAt: observation.marketDataAt,
    metrics: Object.freeze({
      stockClose: observation.stockClose,
      spyClose: observation.spyClose,
      return20dPct: observation.return20dPct,
      relativeVolume20d: observation.relativeVolume20d,
      realizedVolatility20dPct: observation.realizedVolatility20dPct,
      spyReturn20dPct: observation.spyReturn20dPct,
      relativeStrength20dPct: observation.relativeStrength20dPct,
    }),
    regime: Object.freeze({ name: observation.regimeName, confidence: observation.regimeConfidence }),
    outcomes: Object.freeze({ '5d': outcome(5), '20d': outcome(20) }),
  })
}

function matureSamples(
  observations: readonly ResearchObservation[],
  outcomes: ReadonlyMap<number, readonly ResearchOutcome[]>,
): readonly MatureResearchSample[] {
  return Object.freeze(observations.flatMap((observation) => (outcomes.get(observation.id) ?? []).flatMap((outcome) => {
    if (outcome.status !== 'RESOLVED' || outcome.stockReturnPct === null || outcome.spyReturnPct === null
      || outcome.excessReturnPct === null) return []
    return [Object.freeze({
      observationId: observation.id,
      regimeName: observation.regimeName,
      relativeStrength20dPct: observation.relativeStrength20dPct,
      relativeVolume20d: observation.relativeVolume20d,
      horizon: outcome.horizon,
      stockReturnPct: outcome.stockReturnPct,
      spyReturnPct: outcome.spyReturnPct,
      excessReturnPct: outcome.excessReturnPct,
      ruleVersion: observation.ruleVersion,
    })]
  })))
}

function mapSummaryHorizon<T extends { readonly horizon: 5 | 20 }>(row: T) {
  return Object.freeze({ ...row, horizon: `${row.horizon}d` as const })
}

function validateMutationRequest(request: import('node:http').IncomingMessage): { status: number; code: string; message: string } | undefined {
  const originError = validateSettingsOrigin(request)
  if (originError) return { status: 403, code: 'ORIGIN_FORBIDDEN', message: originError }
  const contentType = request.headers['content-type']
  if (Array.isArray(contentType) || !contentType || contentType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    return { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: '请求必须使用 application/json' }
  }
  return undefined
}

function parseSymbolPayload(value: unknown): { symbol: string } {
  if (!isPlainObject(value) || !hasExactKeys(value, ['symbol']) || typeof value.symbol !== 'string') {
    throw new RequestBodyError(400, '请求只能包含字符串字段 symbol')
  }
  try {
    return { symbol: normalizeMarketSymbol(value.symbol) }
  } catch {
    throw new RequestBodyError(400, '市场代码格式无效')
  }
}

function parseOrderPayload(value: unknown): { symbols: readonly string[] } {
  if (!isPlainObject(value) || !hasExactKeys(value, ['symbols']) || !Array.isArray(value.symbols) || value.symbols.length === 0
    || value.symbols.some((symbol) => typeof symbol !== 'string')) {
    throw new RequestBodyError(400, '请求只能包含非空字符串数组 symbols')
  }
  try {
    return { symbols: value.symbols.map((symbol) => normalizeMarketSymbol(symbol as string)) }
  } catch {
    throw new RequestBodyError(400, '排序中包含无效市场代码')
  }
}

function parsePersonalizationPayload(value: unknown): PersonalizationInput {
  if (!isPlainObject(value) || !hasExactKeys(value, ['requestId', 'symbol', 'input'])
    || typeof value.requestId !== 'string' || typeof value.symbol !== 'string' || !isPlainObject(value.input)) {
    throw new RequestBodyError(400, '请求必须包含 requestId、symbol 和 input')
  }
  if (!UUID_PATTERN.test(value.requestId)) throw new RequestBodyError(400, 'requestId 必须是有效 UUID')
  const input = value.input
  const expected = ['investmentMethod', 'baseContributionCents', 'portfolioValueCents', 'currentPositionBps',
    'targetPositionBps', 'cashLimitCents', 'riskTolerance', 'maxSingleContributionBps'] as const
  if (!hasExactKeys(input, expected)) throw new RequestBodyError(400, 'input 字段不完整或包含未知字段')
  if (input.investmentMethod !== 'DCA' && input.investmentMethod !== 'LONG_TERM_ADD') {
    throw new RequestBodyError(400, 'investmentMethod 无效')
  }
  if (input.riskTolerance !== 'CONSERVATIVE' && input.riskTolerance !== 'BALANCED' && input.riskTolerance !== 'AGGRESSIVE') {
    throw new RequestBodyError(400, 'riskTolerance 无效')
  }
  assertSafeInteger(input.baseContributionCents, 'baseContributionCents', 100, 100_000_000)
  assertSafeInteger(input.portfolioValueCents, 'portfolioValueCents', 10_000, 1_000_000_000_000)
  assertSafeInteger(input.currentPositionBps, 'currentPositionBps', 0, 10_000)
  assertSafeInteger(input.targetPositionBps, 'targetPositionBps', 0, 10_000)
  assertSafeInteger(input.cashLimitCents, 'cashLimitCents', 0, input.portfolioValueCents as number)
  if (input.maxSingleContributionBps !== null) {
    assertSafeInteger(input.maxSingleContributionBps, 'maxSingleContributionBps', 0, 10_000)
  }
  let symbol: ReturnType<typeof normalizeMarketSymbol>
  try {
    symbol = normalizeMarketSymbol(value.symbol)
  } catch {
    throw new RequestBodyError(400, '市场代码格式无效')
  }
  return Object.freeze({
    requestId: value.requestId.toLowerCase(), symbol, investmentMethod: input.investmentMethod,
    baseContributionCents: input.baseContributionCents as number, portfolioValueCents: input.portfolioValueCents as number,
    currentPositionBps: input.currentPositionBps as number, targetPositionBps: input.targetPositionBps as number,
    cashLimitCents: input.cashLimitCents as number, riskTolerance: input.riskTolerance,
    maxSingleContributionBps: input.maxSingleContributionBps as number | null,
  })
}

function parseWheelCyclePayload(value: unknown): CreateWheelCycleRequest {
  if (!isPlainObject(value) || typeof value.requestId !== 'string' || typeof value.symbol !== 'string'
    || (value.strategy !== 'CASH_SECURED_PUT' && value.strategy !== 'COVERED_CALL')
    || (value.notes !== undefined && typeof value.notes !== 'string')) {
    throw new RequestBodyError(400, 'Wheel 周期必须包含 requestId、symbol、strategy，可选 notes')
  }
  if (!hasAllowedKeys(value, ['requestId', 'symbol', 'strategy', 'notes'])) throw new RequestBodyError(400, 'Wheel 周期包含未知字段')
  assertUuid(value.requestId, 'requestId')
  if (value.notes !== undefined && value.notes.length > 500) throw new RequestBodyError(400, 'notes 不能超过 500 个字符')
  let symbol: string
  try { symbol = normalizeMarketSymbol(value.symbol) } catch { throw new RequestBodyError(400, '市场代码格式无效') }
  return Object.freeze({ requestId: value.requestId.toLowerCase(), symbol, strategy: value.strategy, ...(value.notes === undefined ? {} : { notes: value.notes }) })
}

function parseWheelLegPayload(value: unknown): CreateWheelLegRequest {
  if (!isPlainObject(value) || typeof value.requestId !== 'string' || !isPlainObject(value.input)) {
    throw new RequestBodyError(400, 'Wheel 开仓必须包含 requestId 和 input')
  }
  if (!hasAllowedKeys(value, ['requestId', 'input'])) throw new RequestBodyError(400, 'Wheel 开仓包含未知字段')
  assertUuid(value.requestId, 'requestId')
  return Object.freeze({ requestId: value.requestId.toLowerCase(), input: parseWheelLegInput(value.input) })
}

function parseWheelPositionPayload(value: unknown): { readonly cycle: CreateWheelCycleRequest; readonly leg: CreateWheelLegRequest } {
  if (!isPlainObject(value) || !isPlainObject(value.cycle) || !isPlainObject(value.leg)
    || !hasAllowedKeys(value, ['cycle', 'leg'])) {
    throw new RequestBodyError(400, 'Wheel 原子开仓必须包含 cycle 和 leg，且不能包含未知字段')
  }
  return Object.freeze({ cycle: parseWheelCyclePayload(value.cycle), leg: parseWheelLegPayload(value.leg) })
}

function parseWheelLegInput(value: Record<string, unknown>): CreateWheelLegRequest['input'] {
  const expected = ['strategy', 'symbol', 'contracts', 'underlyingPriceCents', 'strikePriceCents', 'optionPriceCents',
    'bidCents', 'askCents', 'limitPriceCents', 'feesCents', 'dte', 'deltaBps', 'ivBps', 'ivPercentileBps',
    'marketDataAt', 'eventCheck', 'coverageConfirmed', 'assignmentPlanConfirmed', 'standardContractConfirmed',
    'sharesHeld', 'shareCostCents'] as const
  if (!hasAllowedKeys(value, expected)) throw new RequestBodyError(400, 'Wheel input 字段不完整或包含未知字段')
  if (value.strategy !== 'CASH_SECURED_PUT' && value.strategy !== 'COVERED_CALL') throw new RequestBodyError(400, 'strategy 无效',)
  let symbol: string
  try { symbol = normalizeMarketSymbol(value.symbol as string) } catch { throw new RequestBodyError(400, '市场代码格式无效') }
  assertSafeInteger(value.contracts, 'contracts', 1, 100_000)
  for (const field of ['underlyingPriceCents', 'strikePriceCents', 'optionPriceCents', 'bidCents', 'askCents', 'limitPriceCents'] as const) {
    assertSafeInteger(value[field], field, field === 'optionPriceCents' || field === 'bidCents' || field === 'askCents' || field === 'limitPriceCents' ? 0 : 1, 1_000_000_000)
  }
  assertSafeInteger(value.feesCents, 'feesCents', 0, 100_000_000)
  assertSafeInteger(value.dte, 'dte', 1, 365)
  assertSafeInteger(value.deltaBps, 'deltaBps', -10_000, 10_000)
  assertSafeInteger(value.ivBps, 'ivBps', 0, 10_000)
  assertSafeInteger(value.ivPercentileBps, 'ivPercentileBps', 0, 10_000)
  if (value.marketDataAt !== undefined && typeof value.marketDataAt !== 'string') throw new RequestBodyError(400, 'marketDataAt 必须是时间字符串')
  if (value.eventCheck !== 'CLEAR' && value.eventCheck !== 'PENDING' && value.eventCheck !== 'PRESENT' && value.eventCheck !== 'NOT_APPLICABLE') throw new RequestBodyError(400, 'eventCheck 无效')
  for (const field of ['coverageConfirmed', 'assignmentPlanConfirmed', 'standardContractConfirmed'] as const) {
    if (typeof value[field] !== 'boolean') throw new RequestBodyError(400, `${field} 必须是布尔值`)
  }
  if (value.sharesHeld !== undefined) assertSafeInteger(value.sharesHeld, 'sharesHeld', 0, 10_000_000)
  if (value.shareCostCents !== undefined) assertSafeInteger(value.shareCostCents, 'shareCostCents', 1, 1_000_000_000)
  return Object.freeze({
    strategy: value.strategy as WheelStrategy, symbol, contracts: value.contracts as number,
    underlyingPriceCents: value.underlyingPriceCents as number, strikePriceCents: value.strikePriceCents as number,
    optionPriceCents: value.optionPriceCents as number, bidCents: value.bidCents as number, askCents: value.askCents as number,
    limitPriceCents: value.limitPriceCents as number, feesCents: value.feesCents as number, dte: value.dte as number,
    deltaBps: value.deltaBps as number, ivBps: value.ivBps as number, ivPercentileBps: value.ivPercentileBps as number,
    ...(value.marketDataAt === undefined ? {} : { marketDataAt: value.marketDataAt as string }), eventCheck: value.eventCheck as WheelEventCheck,
    coverageConfirmed: value.coverageConfirmed as boolean, assignmentPlanConfirmed: value.assignmentPlanConfirmed as boolean,
    standardContractConfirmed: value.standardContractConfirmed as boolean,
    ...(value.sharesHeld === undefined ? {} : { sharesHeld: value.sharesHeld as number }),
    ...(value.shareCostCents === undefined ? {} : { shareCostCents: value.shareCostCents as number }),
  })
}

function parseWheelEventPayload(value: unknown): RecordWheelLegEventRequest {
  if (!isPlainObject(value) || typeof value.requestId !== 'string' || typeof value.event !== 'string') {
    throw new RequestBodyError(400, 'Wheel 事件必须包含 requestId 和 event')
  }
  if (!hasAllowedKeys(value, ['requestId', 'event', 'underlyingPriceCents', 'optionPriceCents', 'feesCents', 'note'])) throw new RequestBodyError(400, 'Wheel 事件包含未知字段')
  assertUuid(value.requestId, 'requestId')
  if (!['CLOSED', 'EXPIRED', 'ASSIGNED', 'CALLED_AWAY', 'CANCELLED'].includes(value.event)) throw new RequestBodyError(400, 'event 无效')
  if (value.underlyingPriceCents !== undefined) assertSafeInteger(value.underlyingPriceCents, 'underlyingPriceCents', 1, 1_000_000_000)
  if (value.optionPriceCents !== undefined) assertSafeInteger(value.optionPriceCents, 'optionPriceCents', 0, 1_000_000_000)
  if (value.feesCents !== undefined) assertSafeInteger(value.feesCents, 'feesCents', 0, 1_000_000_000)
  if (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 500)) throw new RequestBodyError(400, 'note 必须是不超过 500 个字符的文本')
  return Object.freeze({ requestId: value.requestId.toLowerCase(), event: value.event as WheelLegEvent,
    ...(value.underlyingPriceCents === undefined ? {} : { underlyingPriceCents: value.underlyingPriceCents as number }),
    ...(value.optionPriceCents === undefined ? {} : { optionPriceCents: value.optionPriceCents as number }),
    ...(value.feesCents === undefined ? {} : { feesCents: value.feesCents as number }),
    ...(value.note === undefined ? {} : { note: value.note as string }) })
}

function parseWheelObservationPayload(value: unknown): RecordWheelLegObservationRequest {
  if (!isPlainObject(value) || typeof value.requestId !== 'string' || typeof value.marketDataAt !== 'string') {
    throw new RequestBodyError(400, 'Wheel 观察必须包含 requestId、marketDataAt 和 underlyingPriceCents')
  }
  const allowed = ['requestId', 'marketDataAt', 'underlyingPriceCents', 'optionMarkPriceCents', 'dteRemaining',
    'estimatedCloseFeesCents', 'underlyingSource', 'disciplineStatus', 'note'] as const
  if (!hasAllowedKeys(value, allowed)) throw new RequestBodyError(400, 'Wheel 观察包含未知字段')
  assertUuid(value.requestId, 'requestId')
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.marketDataAt)
    || !Number.isFinite(new Date(value.marketDataAt).getTime())) throw new RequestBodyError(400, 'marketDataAt 必须是 RFC3339 时间')
  assertSafeInteger(value.underlyingPriceCents, 'underlyingPriceCents', 1, 1_000_000_000)
  if (value.optionMarkPriceCents !== undefined) assertSafeInteger(value.optionMarkPriceCents, 'optionMarkPriceCents', 0, 1_000_000_000)
  if (value.dteRemaining !== undefined) assertSafeInteger(value.dteRemaining, 'dteRemaining', 0, 365)
  if (value.estimatedCloseFeesCents !== undefined) assertSafeInteger(value.estimatedCloseFeesCents, 'estimatedCloseFeesCents', 0, 1_000_000_000)
  if (value.underlyingSource !== undefined && value.underlyingSource !== 'MANUAL' && value.underlyingSource !== 'ALPACA_INDICATIVE') {
    throw new RequestBodyError(400, 'underlyingSource 无效')
  }
  if (value.disciplineStatus !== undefined && !['ON_PLAN', 'DEVIATED', 'REVIEW_NEEDED'].includes(value.disciplineStatus as string)) {
    throw new RequestBodyError(400, 'disciplineStatus 无效')
  }
  if (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 500
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value.note))) throw new RequestBodyError(400, 'note 必须是不超过 500 个字符的纯文本')
  return Object.freeze({
    requestId: value.requestId.toLowerCase(), marketDataAt: value.marketDataAt,
    underlyingPriceCents: value.underlyingPriceCents as number,
    ...(value.optionMarkPriceCents === undefined ? {} : { optionMarkPriceCents: value.optionMarkPriceCents as number }),
    ...(value.dteRemaining === undefined ? {} : { dteRemaining: value.dteRemaining as number }),
    ...(value.estimatedCloseFeesCents === undefined ? {} : { estimatedCloseFeesCents: value.estimatedCloseFeesCents as number }),
    ...(value.underlyingSource === undefined ? {} : { underlyingSource: value.underlyingSource as 'MANUAL' | 'ALPACA_INDICATIVE' }),
    ...(value.disciplineStatus === undefined ? {} : { disciplineStatus: value.disciplineStatus as 'ON_PLAN' | 'DEVIATED' | 'REVIEW_NEEDED' }),
    ...(value.note === undefined ? {} : { note: value.note }),
  })
}

function parseWheelSettingsPayload(value: unknown): SaveWheelSettingsRequest {
  if (!isPlainObject(value) || typeof value.requestId !== 'string') throw new RequestBodyError(400, 'Wheel 设置必须包含 requestId')
  assertUuid(value.requestId, 'requestId')
  const allowed = ['requestId', 'dteMin', 'dteMax', 'deltaMinBps', 'deltaMaxBps', 'ivMinBps', 'ivMaxBps', 'profitTargetBps', 'ruleVersion'] as const
  if (!hasAllowedKeys(value, allowed)) throw new RequestBodyError(400, 'Wheel 设置包含未知字段')
  for (const field of ['dteMin', 'dteMax'] as const) if (value[field] !== undefined) assertSafeInteger(value[field], field, 1, 365)
  for (const field of ['deltaMinBps', 'deltaMaxBps'] as const) if (value[field] !== undefined) assertSafeInteger(value[field], field, 1, 10_000)
  for (const field of ['ivMinBps', 'ivMaxBps', 'profitTargetBps'] as const) if (value[field] !== undefined) assertSafeInteger(value[field], field, 0, 10_000)
  if (value.ruleVersion !== undefined && (typeof value.ruleVersion !== 'string' || value.ruleVersion.length > 64)) throw new RequestBodyError(400, 'ruleVersion 无效')
  return Object.freeze({ requestId: value.requestId.toLowerCase(), ...(value.dteMin === undefined ? {} : { dteMin: value.dteMin as number }), ...(value.dteMax === undefined ? {} : { dteMax: value.dteMax as number }),
    ...(value.deltaMinBps === undefined ? {} : { deltaMinBps: value.deltaMinBps as number }), ...(value.deltaMaxBps === undefined ? {} : { deltaMaxBps: value.deltaMaxBps as number }),
    ...(value.ivMinBps === undefined ? {} : { ivMinBps: value.ivMinBps as number }), ...(value.ivMaxBps === undefined ? {} : { ivMaxBps: value.ivMaxBps as number }),
    ...(value.profitTargetBps === undefined ? {} : { profitTargetBps: value.profitTargetBps as number }), ...(value.ruleVersion === undefined ? {} : { ruleVersion: value.ruleVersion as string }) })
}

function parseWheelPathId(url: string | undefined, label: string): string | undefined {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.search || parsed.hash) throw new RequestBodyError(400, `${label}路径不能包含查询参数`)
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2 || segments[1] !== (label === '周期' ? 'legs' : 'events')) return undefined
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(segments[0])) throw new RequestBodyError(400, `${label} ID 无效`)
  if (segments.length !== 2) throw new RequestBodyError(404, '接口不存在')
  return segments[0]
}

function parseWheelLegSubresource(url: string | undefined): Readonly<{
  legId: string
  resource: 'events' | 'observations'
  search: string
  searchParams: URLSearchParams
}> {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length !== 2 || (segments[1] !== 'events' && segments[1] !== 'observations')) {
    throw new RequestBodyError(404, '接口不存在')
  }
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(segments[0] ?? '')) throw new RequestBodyError(400, '持仓 ID 无效')
  if (parsed.hash) throw new RequestBodyError(400, '持仓路径不能包含片段')
  return Object.freeze({ legId: segments[0] as string, resource: segments[1], search: parsed.search, searchParams: parsed.searchParams })
}

function parseWheelObservationLimit(searchParams: URLSearchParams): number {
  if ([...searchParams.keys()].some((key) => key !== 'limit') || searchParams.getAll('limit').length > 1) {
    throw new RequestBodyError(400, 'Wheel 观察查询只能包含一个 limit')
  }
  const rawLimit = searchParams.get('limit') ?? '20'
  if (!/^\d+$/.test(rawLimit)) throw new RequestBodyError(400, 'limit 必须是 1–100 的整数')
  const limit = Number(rawLimit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RequestBodyError(400, 'limit 必须是 1–100 的整数')
  return limit
}

function publicWheelObservation(observation: ReturnType<WheelApiService['getObservations']>[number]) {
  const { requestId: _requestId, ...publicObservation } = observation
  return Object.freeze(publicObservation)
}

function validateExactReadPath(url: string | undefined, label: string): RequestBodyError | undefined {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.pathname !== '/') return new RequestBodyError(404, `${label}接口不存在`)
  if (parsed.search || parsed.hash) return new RequestBodyError(400, `${label}请求不能包含查询参数`)
  return undefined
}

function parseWheelMarketOptionsQuery(url: string | undefined): {
  symbol: string
  strategy: WheelOptionStrategy
  dteMin: number
  dteMax: number
} {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.pathname !== '/') throw new RequestBodyError(404, '期权行情接口不存在')
  const allowed = ['symbol', 'strategy', 'dteMin', 'dteMax'] as const
  if (parsed.hash || [...parsed.searchParams.keys()].some((key) => !allowed.includes(key as typeof allowed[number]))
    || allowed.some((key) => parsed.searchParams.getAll(key).length !== 1)) {
    throw new RequestBodyError(400, '期权行情请求必须且只能包含 symbol、strategy、dteMin、dteMax')
  }
  let symbol: string
  try { symbol = normalizeMarketSymbol(parsed.searchParams.get('symbol') ?? '') } catch {
    throw new RequestBodyError(400, '市场代码格式无效')
  }
  const rawStrategy = parsed.searchParams.get('strategy')
  if (rawStrategy !== 'CASH_SECURED_PUT' && rawStrategy !== 'COVERED_CALL') {
    throw new RequestBodyError(400, 'strategy 必须是 CASH_SECURED_PUT 或 COVERED_CALL')
  }
  const dteMin = parseWheelDte(parsed.searchParams.get('dteMin'), 'dteMin')
  const dteMax = parseWheelDte(parsed.searchParams.get('dteMax'), 'dteMax')
  if (dteMin > dteMax) throw new RequestBodyError(400, 'dteMin 不能大于 dteMax')
  return Object.freeze({ symbol, strategy: rawStrategy, dteMin, dteMax })
}

function parseWheelDte(value: string | null, field: string): number {
  if (!value || !/^\d+$/.test(value)) throw new RequestBodyError(400, `${field} 必须是 1–365 的整数`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 365) throw new RequestBodyError(400, `${field} 必须是 1–365 的整数`)
  return parsed
}

function assertUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) throw new RequestBodyError(400, `${field} 必须是有效 UUID`,)
}

function hasAllowedKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function assertSafeInteger(value: unknown, field: string, minimum: number, maximum: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RequestBodyError(400, `${field} 必须是 ${minimum}–${maximum} 的安全整数`)
  }
}

function parsePathSymbol(url: string | undefined): string {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.search || parsed.hash) throw new RequestBodyError(400, '删除请求不能包含查询参数')
  const pathname = parsed.pathname
  const segments = pathname.split('/').filter(Boolean)
  if (segments.length !== 1) throw new RequestBodyError(400, '删除路径必须包含一个市场代码')
  try {
    return normalizeMarketSymbol(decodeURIComponent(segments[0]))
  } catch {
    throw new RequestBodyError(400, '市场代码格式无效')
  }
}

function parseAnalysisPathSymbol(url: string | undefined): string {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.search || parsed.hash) throw new RequestBodyError(400, '单股分析请求不能包含查询参数')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length !== 1) throw new RequestBodyError(400, '单股分析路径必须包含一个市场代码')
  try { return normalizeMarketSymbol(decodeURIComponent(segments[0])) } catch {
    throw new RequestBodyError(400, '市场代码格式无效')
  }
}

function parseResearchPathSymbol(url: string | undefined): string {
  const parsed = new URL(url ?? '/', 'http://local.invalid')
  if (parsed.search || parsed.hash) throw new RequestBodyError(400, '单股研究请求不能包含查询参数')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length !== 1) throw new RequestBodyError(400, '单股研究路径必须包含一个市场代码')
  try { return normalizeMarketSymbol(decodeURIComponent(segments[0])) } catch {
    throw new RequestBodyError(400, '市场代码格式无效')
  }
}

function assertEmptyBody(request: import('node:http').IncomingMessage, maxBytes: number): Promise<void> {
  const transferEncoding = request.headers['transfer-encoding']
  if (transferEncoding !== undefined) {
    return Promise.reject(new RequestBodyError(400, '删除请求不能包含 Transfer-Encoding 请求体'))
  }

  const contentLength = request.headers['content-length']
  if (Array.isArray(contentLength) || (typeof contentLength === 'string' && !/^\d+$/.test(contentLength))) {
    return Promise.reject(new RequestBodyError(400, 'Content-Length 无效'))
  }
  if (typeof contentLength === 'string') {
    const declaredBytes = Number(contentLength)
    if (declaredBytes > maxBytes) return Promise.reject(new RequestBodyError(413, `请求数据过大，不能超过 ${maxBytes} 字节`))
    if (declaredBytes > 0) return Promise.reject(new RequestBodyError(400, '删除请求不能包含请求体'))
  }

  return new Promise((resolve, reject) => {
    let receivedBytes = 0
    let settled = false
    request.on('data', (chunk: Buffer | string) => {
      if (settled) return
      receivedBytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk)
      if (receivedBytes > maxBytes) {
        settled = true
        reject(new RequestBodyError(413, `请求数据过大，不能超过 ${maxBytes} 字节`))
      }
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      if (receivedBytes > 0) reject(new RequestBodyError(400, '删除请求不能包含请求体'))
      else resolve()
    })
    request.on('error', () => {
      if (settled) return
      settled = true
      reject(new RequestBodyError(400, '读取删除请求失败'))
    })
  })
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value)
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key))
}

function writeWatchlistError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, error.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST', error.message)
    return
  }
  if (error instanceof SymbolValidationError) {
    const status = error.code === 'UNSUPPORTED_ASSET' ? 422 : error.code === 'PROVIDER_UNAVAILABLE' ? 503 : 400
    writeApiError(response, status, error.code, error.message, 'symbol')
    return
  }
  if (error instanceof WatchlistServiceError) {
    const status = error.code === 'DUPLICATE_SYMBOL' || error.code === 'CORE_ASSET_PROTECTED' || error.code === 'WATCHLIST_FULL'
      ? 409
      : error.code === 'NOT_FOUND' ? 404 : 400
    writeApiError(response, status, error.code, error.message, error.code === 'INVALID_ORDER' ? 'symbols' : 'symbol')
    return
  }
  if (error instanceof Error && error.message === '市场代码格式无效') {
    writeApiError(response, 400, 'INVALID_SYMBOL', '市场代码格式无效', 'symbol')
    return
  }
  writeApiError(response, 500, 'INTERNAL_ERROR', '自选列表操作失败，请稍后重试')
}

function writeSingleStockAnalysisError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, 'INVALID_SYMBOL', error.message)
    return
  }
  const code = error instanceof SingleStockAnalysisError
    ? error.code
    : typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code : undefined
  if (code === 'INVALID_SYMBOL') writeApiError(response, 400, code, '市场代码格式无效')
  else if (code === 'NOT_FOUND') writeApiError(response, 404, code, '该股票尚未加入本地自选')
  else if (code === 'UNSUPPORTED_ASSET') writeApiError(response, 409, code, '该标的不是支持的普通股')
  else writeApiError(response, 503, 'PROVIDER_UNAVAILABLE', '单股行情暂不可用，请稍后重试')
}

function writeSingleStockResearchError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, 'INVALID_SYMBOL', error.message)
    return
  }
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code : undefined
  if (code === 'NOT_FOUND') writeApiError(response, 404, code, '该股票尚未加入本地自选')
  else if (code === 'UNSUPPORTED_ASSET') writeApiError(response, 409, code, '该标的不是支持的普通股')
  else writeApiError(response, 500, 'INTERNAL_ERROR', '读取单股研究数据失败，请稍后重试')
}

function writePersonalizationError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, error.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST', error.message)
    return
  }
  if (error instanceof PersonalizationServiceError) {
    const status = error.code === 'CONFLICTING_REQUEST' ? 409
      : error.code === 'STALE_OR_UNAVAILABLE_MARKET' ? 503 : 422
    writeApiError(response, status, error.code, error.message, error.field)
    return
  }
  if (error instanceof Error && error.message === '市场代码格式无效') {
    writeApiError(response, 400, 'INVALID_SYMBOL', '市场代码格式无效', 'symbol')
    return
  }
  writeApiError(response, 500, 'INTERNAL_ERROR', '生成 Paper 建议失败，请稍后重试')
}

function writeWheelError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, error.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST', error.message)
    return
  }
  if (error instanceof WheelServiceError) {
    const status = error.code === 'CYCLE_NOT_FOUND' || error.code === 'LEG_NOT_FOUND' ? 404
      : error.code === 'CONFLICTING_REQUEST' || error.code === 'LEG_NOT_OBSERVABLE' ? 409
        : error.code === 'CHECK_BLOCKED' || error.code === 'INVALID_INPUT' ? 422
          : error.code === 'INVALID_SYMBOL' ? 400 : error.code === 'INVALID_EVENT' ? 409 : 400
    writeApiError(response, status, error.code, error.message, error.field)
    return
  }
  if (error instanceof Error && /market symbol|市场代码/.test(error.message)) {
    writeApiError(response, 400, 'INVALID_SYMBOL', '市场代码格式无效', 'symbol')
    return
  }
  writeApiError(response, 500, 'INTERNAL_ERROR', 'Wheel 记录失败，请稍后重试')
}

function writeWheelMarketError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, error.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', error.message)
    return
  }
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code : 'PROVIDER_UNAVAILABLE'
  const mapping: Record<string, { status: number; message: string }> = {
    PROVIDER_NOT_CONFIGURED: { status: 503, message: 'Alpaca Paper 只读连接尚未配置' },
    PROVIDER_TIMEOUT: { status: 504, message: 'Alpaca 只读请求超时' },
    PROVIDER_RESPONSE_TOO_LARGE: { status: 502, message: 'Alpaca 响应超过安全上限' },
    PROVIDER_INVALID_RESPONSE: { status: 502, message: 'Alpaca 返回了无效数据' },
    PROVIDER_UNAVAILABLE: { status: 502, message: 'Alpaca 只读数据暂不可用' },
  }
  const mapped = mapping[code] ?? mapping.PROVIDER_UNAVAILABLE
  writeApiError(response, mapped.status, code in mapping ? code : 'PROVIDER_UNAVAILABLE', mapped.message)
}

function writeOpportunityRadarError(response: import('node:http').ServerResponse, error: unknown): void {
  if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, error.status === 413 ? 'PAYLOAD_TOO_LARGE'
      : error.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', error.message)
    return
  }
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code : undefined
  const message = error instanceof Error ? error.message : ''
  if (code === 'NOT_FOUND' || message === 'opportunity not found') writeApiError(response, 404, 'NOT_FOUND', '机会不存在')
  else if (code === 'CONFLICTING_REQUEST' || message === 'requestId is already bound to different feedback') {
    writeApiError(response, 409, 'CONFLICTING_REQUEST', 'requestId 已用于不同的反馈')
  }
  else if (message === 'cursor is invalid') writeApiError(response, 400, 'INVALID_CURSOR', 'cursor 无效')
  else if (code === 'NOT_IMPLEMENTED') writeApiError(response, 501, code, '机会雷达服务尚未接线')
  else writeApiError(response, 500, 'INTERNAL_ERROR', '读取机会雷达失败，请稍后重试')
}

/**
 * What the commitment ledger claims, stated on every read so the page cannot imply more.
 *
 * The ledger records and enforces a decision the user made; it does not assert that the
 * decision was good, nor that the detector that surfaced the candidate has any edge.
 */
/** Stated on every candidate read, so the list cannot be mistaken for a recommendation. */
const RADAR_CANDIDATE_BOUNDARY = '这份名单由固定规则机械排序，无人工挑选。'
  + '它不表示这些股票会上涨，也不表示该规则已被证明具有择时优势——前向样本仍在累积。'

const RADAR_RESEARCH_BOUNDARY = '承诺账本只记录并冻结你自己写下的规则与论点；'
  + '它不表示该标的会上涨，也不表示筛选规则已被证明具有优势。'

/** `/detail/{symbol}` under the candidates mount. */
function parseRadarDetailRoute(raw: string | undefined): string | undefined {
  const parsed = new URL(raw ?? '/', 'http://local.invalid')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 0 || segments[0] !== 'detail') return undefined
  if (segments.length !== 2) throw new RequestBodyError(404, '候选详情接口不存在')
  if (parsed.search) throw new RequestBodyError(400, '候选详情请求不能包含查询参数')
  try { return normalizeMarketSymbol(decodeURIComponent(segments[1] ?? '')) }
  catch { throw new RequestBodyError(400, '市场代码格式无效') }
}

/** `/ignored/{symbol}` under the candidates mount; anything else falls through to the list. */
function parseRadarIgnoreRoute(raw: string | undefined): { readonly symbol: string } | undefined {
  const parsed = new URL(raw ?? '/', 'http://local.invalid')
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 0 || segments[0] !== 'ignored') return undefined
  if (segments.length !== 2) throw new RequestBodyError(404, '忽略接口不存在')
  if (parsed.search) throw new RequestBodyError(400, '忽略请求不能包含查询参数')
  let symbol: string
  try { symbol = normalizeMarketSymbol(decodeURIComponent(segments[1] ?? '')) }
  catch { throw new RequestBodyError(400, '市场代码格式无效') }
  return { symbol }
}

type RadarCommitmentRoute =
  | Readonly<{ kind: 'LIST'; status?: 'OPEN' | 'CLOSED' }>
  | Readonly<{ kind: 'CREATE' }>
  | Readonly<{ kind: 'EVENTS'; id: string }>
  | Readonly<{ kind: 'ADDS'; id: string }>

function parseRadarCommitmentRoute(raw: string | undefined, method: string | undefined): RadarCommitmentRoute {
  const requestTarget = raw ?? '/'
  const rawPath = requestTarget.split(/[?#]/, 1)[0] ?? '/'
  if (rawPath.includes('%') || rawPath.includes('//')) throw new RequestBodyError(400, '承诺路径无效')
  const parsed = new URL(requestTarget, 'http://local.invalid')
  if (parsed.hash) throw new RequestBodyError(400, '承诺请求不能包含片段')
  const segments = parsed.pathname.split('/').filter(Boolean)

  if (segments.length === 0 && method === 'POST') {
    if (parsed.search) throw new RequestBodyError(400, '承诺写入不能包含查询参数')
    return Object.freeze({ kind: 'CREATE' as const })
  }
  if (segments.length === 0) {
    const status = parsed.searchParams.get('status')
    if ([...parsed.searchParams.keys()].some((key) => key !== 'status')
      || parsed.searchParams.getAll('status').length > 1) {
      throw new RequestBodyError(400, '承诺列表包含未知或重复查询参数')
    }
    if (status !== null && status !== 'OPEN' && status !== 'CLOSED') {
      throw new RequestBodyError(400, 'status 只支持 OPEN 或 CLOSED')
    }
    return Object.freeze(status === null ? { kind: 'LIST' as const } : { kind: 'LIST' as const, status })
  }
  if (parsed.search) throw new RequestBodyError(400, '承诺写入不能包含查询参数')
  if (segments.length === 2 && segments[1] === 'events') {
    return Object.freeze({ kind: 'EVENTS' as const, id: parseRadarCommitmentId(segments[0] ?? '') })
  }
  if (segments.length === 2 && segments[1] === 'adds') {
    return Object.freeze({ kind: 'ADDS' as const, id: parseRadarCommitmentId(segments[0] ?? '') })
  }
  throw new RequestBodyError(404, '承诺接口不存在')
}

function parseRadarCommitmentId(raw: string): string {
  let decoded: string
  try { decoded = decodeURIComponent(raw) } catch { throw new RequestBodyError(400, '承诺 ID 无效') }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(decoded)) throw new RequestBodyError(400, '承诺 ID 无效')
  return decoded
}

async function findRadarCommitment(
  service: RadarCommitmentApiService,
  id: string,
  asOf: string,
): Promise<RadarCommitment | undefined> {
  return (await service.list({ asOf })).find((commitment) => commitment.id === id)
}

function writeRadarCommitmentError(response: import('node:http').ServerResponse, error: unknown): void {
  const message = error instanceof Error ? error.message : ''
  if (error instanceof CommitmentRequestError) {
    writeApiError(response, 400, 'INVALID_REQUEST', error.message, error.field)
  } else if (error instanceof RequestBodyError) {
    writeApiError(response, error.status, error.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', error.message)
  } else if (/UNIQUE constraint|PRIMARY KEY/i.test(message)) {
    // requestId 推出主键，所以这是重复提交而不是新承诺。账本不可删除，绝不再写一条。
    writeApiError(response, 409, 'ALREADY_RECORDED', '这条承诺已经记录过了；账本不可修改，不会重复写入')
  } else if (/already closed/i.test(message)) {
    writeApiError(response, 409, 'ALREADY_CLOSED', '该承诺已平仓，不能再追加事件')
  } else if (/FOREIGN KEY/i.test(message)) {
    writeApiError(response, 404, 'NOT_FOUND', '承诺不存在')
  } else if (/frozen|append-only/i.test(message)) {
    writeApiError(response, 409, 'IMMUTABLE', '承诺一经确认即冻结，不能修改')
  } else if (error instanceof Error && /required|must be|不能|必须/.test(message)) {
    writeApiError(response, 400, 'INVALID_REQUEST', message)
  } else {
    writeApiError(response, 500, 'INTERNAL_ERROR', '写入承诺账本失败，请稍后重试')
  }
}

function writeApiError(
  response: import('node:http').ServerResponse,
  status: number,
  code: string,
  message: string,
  field?: string,
): void {
  writeJson(response, status, { success: false, error: { code, message, ...(field ? { field } : {}) } })
}

function readJsonBody(request: import('node:http').IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let receivedBytes = 0
    let settled = false

    request.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      receivedBytes += buffer.byteLength
      if (receivedBytes > maxBytes) {
        settled = true
        reject(new RequestBodyError(413, `设置数据过大，不能超过 ${maxBytes} 字节`))
        return
      }
      chunks.push(buffer)
    })
    request.on('end', () => {
      if (settled) return
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new RequestBodyError(400, '设置内容不是有效的 JSON'))
      }
    })
    request.on('error', () => {
      if (settled) return
      settled = true
      reject(new RequestBodyError(400, '读取请求数据失败'))
    })
  })
}

function validateSettingsOrigin(request: import('node:http').IncomingMessage): string | undefined {
  const fetchSite = request.headers['sec-fetch-site']
  if (Array.isArray(fetchSite) || fetchSite?.toLowerCase() === 'cross-site') {
    return '跨站请求不能修改设置'
  }

  const origin = request.headers.origin
  if (origin === undefined) return undefined
  if (Array.isArray(origin)) return '设置请求必须来自当前应用同源页面'

  const host = request.headers.host
  if (!host || Array.isArray(host) || host.trim() !== host) {
    return '设置请求必须来自当前应用同源页面'
  }
  if (!LOCAL_APP_AUTHORITIES.has(host.toLowerCase())) {
    return '设置请求必须来自当前应用同源页面'
  }

  try {
    const isSecure = Boolean((request.socket as { encrypted?: boolean } | undefined)?.encrypted)
    const expectedUrl = new URL(`${isSecure ? 'https:' : 'http:'}//${host}`)
    const originUrl = new URL(origin)
    const hostIsAuthorityOnly = expectedUrl.host.toLowerCase() === host.toLowerCase()
      && expectedUrl.pathname === '/'
      && expectedUrl.search === ''
      && expectedUrl.hash === ''
      && expectedUrl.username === ''
      && expectedUrl.password === ''
    const originIsCanonical = origin === originUrl.origin

    if (!hostIsAuthorityOnly || !originIsCanonical || originUrl.origin !== expectedUrl.origin) {
      return '设置请求必须来自当前应用同源页面'
    }
  } catch {
    return '设置请求必须来自当前应用同源页面'
  }

  return undefined
}

function writeJson(response: import('node:http').ServerResponse, status: number, payload: unknown) {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify(payload))
}
