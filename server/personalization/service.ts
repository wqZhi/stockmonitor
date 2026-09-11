import { createHash, randomUUID } from 'node:crypto'

import type { DashboardApiResponse } from '../../src/api/dashboard.ts'
import type { RuleConfig } from '../config/rules.ts'
import type { SqlitePersonalizationRepository, StoredRecommendation } from '../db/personalization-repository.ts'
import type { SqliteWatchlistRepository } from '../db/watchlist-repository.ts'
import { decidePersonalizedAction, type PersonalizationInput } from './decision.ts'

export type PersonalizationServiceErrorCode =
  | 'UNSUPPORTED_SYMBOL'
  | 'CAPABILITY_NOT_FULL'
  | 'STALE_OR_UNAVAILABLE_MARKET'
  | 'CONFLICTING_REQUEST'

export class PersonalizationServiceError extends Error {
  constructor(readonly code: PersonalizationServiceErrorCode, message: string, readonly field?: string) {
    super(message)
  }
}

export class PersonalizationService {
  constructor(
    private readonly repository: SqlitePersonalizationRepository,
    private readonly watchlists: SqliteWatchlistRepository,
    private readonly getOfficialDashboard: () => Promise<DashboardApiResponse>,
    private readonly getRules: () => RuleConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  getDefault(symbol: string) {
    const item = this.watchlists.findItem(symbol)
    const defaults = this.repository.getDefaults(symbol)
    const latest = this.repository.findLatestRecommendation(symbol)
    const capabilityCoverage = item?.assessment.capabilityCoverage ?? 'UNSUPPORTED'
    const ruleValidationStatus = item?.assessment.ruleValidationStatus ?? 'UNVALIDATED'
    const eligible = Boolean(item) && capabilityCoverage === 'FULL'
    return Object.freeze({
      symbol,
      eligibility: Object.freeze({
        eligible,
        code: !item ? 'UNSUPPORTED_SYMBOL' as const : eligible ? 'ELIGIBLE' as const : 'CAPABILITY_NOT_FULL' as const,
        capabilityCoverage,
        ruleValidationStatus,
        reasons: Object.freeze(item?.assessment.reasons ? [...item.assessment.reasons] : ['标的不在本地 ETF 自选列表中']),
      }),
      profile: eligible ? defaults.profile ?? null : null,
      assetPreference: eligible ? defaults.preference ?? null : null,
      latestDecision: eligible && latest ? toDecisionDto(latest) : null,
    })
  }

  async recommend(input: PersonalizationInput) {
    const existing = this.repository.findRecommendationByRequestId(input.requestId)
    if (existing) {
      if (existing.symbol !== input.symbol
        || canonicalJson(existing.inputSnapshot) !== canonicalJson({ symbol: input.symbol, ...toInputSnapshot(input) })) {
        throw new PersonalizationServiceError('CONFLICTING_REQUEST', 'requestId 已用于不同的个性化输入', 'requestId')
      }
      return { created: false, data: this.resultData(input.symbol, existing) }
    }

    const item = this.watchlists.findItem(input.symbol)
    if (!item) throw new PersonalizationServiceError('UNSUPPORTED_SYMBOL', '该 ETF 暂不支持个性化建议', 'symbol')
    if (item.assessment.capabilityCoverage !== 'FULL') {
      throw new PersonalizationServiceError('CAPABILITY_NOT_FULL', '该 ETF 尚不具备完整个性化决策能力', 'symbol')
    }

    let dashboard: DashboardApiResponse
    try {
      dashboard = await this.getOfficialDashboard()
    } catch {
      throw new PersonalizationServiceError('STALE_OR_UNAVAILABLE_MARKET', '正式看板暂不可用，未生成新的 Paper 建议')
    }
    const asset = dashboard.assets.find(({ id }) => id === input.symbol)
    if (!asset) throw new PersonalizationServiceError('UNSUPPORTED_SYMBOL', '正式看板没有该标的的完整分析', 'symbol')
    const diagnostic = dashboard.shadowDiagnostics?.[asset.id]
    if (!diagnostic?.candidateObservation?.marketDataAt) {
      throw new PersonalizationServiceError('STALE_OR_UNAVAILABLE_MARKET', '正式看板缺少可核验的行情时间水位')
    }
    if (diagnostic.dataQuality.status === 'MISSING' || diagnostic.dataQuality.status === 'CONFLICTED') {
      throw new PersonalizationServiceError('STALE_OR_UNAVAILABLE_MARKET', '正式行情数据缺失或冲突，未生成新的 Paper 建议')
    }

    const rules = this.getRules()
    const marketSnapshot = Object.freeze({
      source: 'OFFICIAL_DASHBOARD' as const,
      generatedAt: dashboard.meta.generatedAt,
      marketDataAt: diagnostic.candidateObservation.marketDataAt,
      dataQualityStatus: diagnostic.dataQuality.status,
      direction: asset.direction,
      stage: asset.stage,
      capabilityCoverage: item.assessment.capabilityCoverage,
      ruleValidationStatus: diagnostic.ruleValidationStatus,
      ruleVersion: rules.ruleVersion,
      ruleSnapshot: Object.freeze(JSON.parse(JSON.stringify(rules)) as Record<string, unknown>),
    })
    const generatedAt = this.now().toISOString()
    const decision = decidePersonalizedAction(input, marketSnapshot, new Date(generatedAt))
    const inputSnapshot = Object.freeze({ symbol: input.symbol, ...toInputSnapshot(input) })
    const persistedMarketSnapshot = Object.freeze({ ...marketSnapshot, ruleSnapshot: undefined })
    const ruleSnapshot = marketSnapshot.ruleSnapshot
    const snapshotSha256 = createHash('sha256').update(canonicalJson({ inputSnapshot, marketSnapshot: persistedMarketSnapshot, ruleSnapshot })).digest('hex')
    const recommendationInput = {
      id: randomUUID(), requestId: input.requestId, symbol: input.symbol, generatedAt,
      status: decision.status, action: decision.action, multiplierBps: decision.multiplierBps,
      recommendedAmountCents: decision.recommendedAmountCents, projectedPositionBps: decision.projectedPositionBps,
      reasons: decision.reasons, constraints: decision.constraints, tranchePlan: decision.tranchePlan,
      inputSnapshot, marketSnapshot: persistedMarketSnapshot, ruleSnapshot, snapshotSha256,
    } as const
    const recommendation = this.repository.persistInputsAndRecommendation({
      investmentMethod: input.investmentMethod, baseContributionCents: input.baseContributionCents,
      portfolioValueCents: input.portfolioValueCents, cashLimitCents: input.cashLimitCents,
      riskTolerance: input.riskTolerance, maxSingleContributionBps: input.maxSingleContributionBps,
    }, { symbol: input.symbol, currentPositionBps: input.currentPositionBps, targetPositionBps: input.targetPositionBps }, recommendationInput, generatedAt)
    return { created: true, data: this.resultData(input.symbol, recommendation) }
  }

  private resultData(symbol: string, recommendation: StoredRecommendation) {
    return Object.freeze({
      profile: inputProfile(recommendation.inputSnapshot),
      assetPreference: inputPreference(symbol, recommendation.inputSnapshot),
      decision: toDecisionDto(recommendation),
    })
  }
}

function toInputSnapshot(input: PersonalizationInput): Readonly<Record<string, unknown>> {
  return Object.freeze({
    investmentMethod: input.investmentMethod, baseContributionCents: input.baseContributionCents,
    portfolioValueCents: input.portfolioValueCents, currentPositionBps: input.currentPositionBps,
    targetPositionBps: input.targetPositionBps, cashLimitCents: input.cashLimitCents,
    riskTolerance: input.riskTolerance, maxSingleContributionBps: input.maxSingleContributionBps,
  })
}

function inputProfile(snapshot: Readonly<Record<string, unknown>>) {
  const { symbol: _symbol, currentPositionBps: _current, targetPositionBps: _target, ...profile } = snapshot
  return Object.freeze(profile)
}

function inputPreference(symbol: string, snapshot: Readonly<Record<string, unknown>>) {
  return Object.freeze({ symbol, currentPositionBps: snapshot.currentPositionBps, targetPositionBps: snapshot.targetPositionBps })
}

function toDecisionDto(stored: StoredRecommendation) {
  const market = stored.marketSnapshot
  return Object.freeze({
    id: stored.id, requestId: stored.requestId, symbol: stored.symbol, generatedAt: stored.generatedAt,
    status: stored.status, action: stored.action, multiplierBps: stored.multiplierBps,
    recommendedAmountCents: stored.recommendedAmountCents, projectedPositionBps: stored.projectedPositionBps,
    reasons: stored.reasons, constraints: stored.constraints, tranchePlan: stored.tranchePlan,
    stale: market.dataQualityStatus === 'STALE' || (typeof market.marketDataAt === 'string'
      && Date.parse(stored.generatedAt) - Date.parse(market.marketDataAt) > 60 * 60_000),
    market: Object.freeze({ source: market.source, generatedAt: market.generatedAt, direction: market.direction,
      marketDataAt: market.marketDataAt, dataQualityStatus: market.dataQualityStatus,
      stage: market.stage, ruleValidationStatus: market.ruleValidationStatus, ruleVersion: market.ruleVersion }),
    snapshotSha256: stored.snapshotSha256,
  })
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(',')}}`
  }
  return JSON.stringify(value)
}
