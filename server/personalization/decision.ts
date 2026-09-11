import type { CapabilityCoverage, RuleValidationStatus } from '../../src/data/assetProfile.ts'
import type { Direction, SignalStage } from '../../src/types.ts'
import type { DataQualityStatus } from '../market/dataQuality.ts'

export type InvestmentMethod = 'DCA' | 'LONG_TERM_ADD'
export type RiskTolerance = 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE'
export type RecommendationMultiplierBps = 0 | 5_000 | 7_500 | 10_000 | 12_500

export interface PersonalizationInput {
  readonly requestId: string
  readonly symbol: string
  readonly investmentMethod: InvestmentMethod
  readonly baseContributionCents: number
  readonly portfolioValueCents: number
  readonly currentPositionBps: number
  readonly targetPositionBps: number
  readonly cashLimitCents: number
  readonly riskTolerance: RiskTolerance
  readonly maxSingleContributionBps: number | null
}

export interface OfficialMarketSnapshot {
  readonly source: 'OFFICIAL_DASHBOARD'
  readonly generatedAt: string
  readonly marketDataAt?: string
  readonly dataQualityStatus?: DataQualityStatus
  readonly direction: Direction
  readonly stage: SignalStage
  readonly capabilityCoverage: CapabilityCoverage
  readonly ruleValidationStatus: RuleValidationStatus
  readonly ruleVersion: string
  readonly ruleSnapshot: Readonly<Record<string, unknown>>
}

export interface RecommendationTranche {
  readonly percentBps: number
  readonly amountCents: number
  readonly condition: string
}

export interface PersonalizationDecision {
  readonly status: 'RECOMMENDED' | 'BLOCKED'
  readonly action: 'SKIP' | 'REDUCED' | 'BASE' | 'ENHANCED'
  readonly multiplierBps: RecommendationMultiplierBps
  readonly recommendedAmountCents: number
  readonly projectedPositionBps: number
  readonly reasons: readonly string[]
  readonly constraints: readonly string[]
  readonly tranchePlan: readonly RecommendationTranche[]
  readonly stale: boolean
}

export class PersonalizationDecisionError extends Error {
  constructor(readonly code: 'ASSET_NOT_ELIGIBLE' | 'UNTRUSTED_MARKET_SOURCE' | 'INVALID_MARKET_SNAPSHOT', message: string) {
    super(message)
  }
}

const TIERS: readonly RecommendationMultiplierBps[] = [12_500, 10_000, 7_500, 5_000, 0]
const MAX_OFFICIAL_SNAPSHOT_AGE_MS = 60 * 60_000

export function decidePersonalizedAction(
  input: PersonalizationInput,
  market: OfficialMarketSnapshot,
  now = new Date(),
): PersonalizationDecision {
  if (market.source !== 'OFFICIAL_DASHBOARD') {
    throw new PersonalizationDecisionError('UNTRUSTED_MARKET_SOURCE', '个性化建议只能使用正式看板结果')
  }
  if (market.capabilityCoverage !== 'FULL') {
    throw new PersonalizationDecisionError('ASSET_NOT_ELIGIBLE', '该标的尚不具备完整个性化决策能力')
  }
  const generatedAtMs = Date.parse(market.generatedAt)
  if (!Number.isFinite(generatedAtMs) || generatedAtMs > now.getTime() + 60_000) {
    throw new PersonalizationDecisionError('INVALID_MARKET_SNAPSHOT', '正式行情快照时间无效')
  }

  const marketDataAtMs = market.marketDataAt ? Date.parse(market.marketDataAt) : generatedAtMs
  const stale = market.dataQualityStatus === 'STALE' || !Number.isFinite(marketDataAtMs)
    || now.getTime() - marketDataAtMs > MAX_OFFICIAL_SNAPSHOT_AGE_MS
  const requestedMultiplier = selectMarketMultiplier(input.investmentMethod, input.riskTolerance, market, stale)
  const targetGapLimitCents = calculateTargetGapLimit(input)
  const singleContributionLimitCents = input.maxSingleContributionBps === null
    ? Number.MAX_SAFE_INTEGER
    : floorMulDiv(input.portfolioValueCents, input.maxSingleContributionBps, 10_000)
  const hardLimitCents = Math.max(0, Math.min(input.cashLimitCents, targetGapLimitCents, singleContributionLimitCents))
  const multiplierBps = selectAffordableTier(requestedMultiplier, input.baseContributionCents, hardLimitCents)
  const recommendedAmountCents = floorMulDiv(input.baseContributionCents, multiplierBps, 10_000)
  const projectedPositionBps = calculateProjectedPositionBps(input, recommendedAmountCents)
  const constraints = buildConstraints(input, hardLimitCents, targetGapLimitCents, singleContributionLimitCents, stale)
  const reasons = buildReasons(input, market, multiplierBps, requestedMultiplier, stale)

  return Object.freeze({
    status: multiplierBps === 0 ? 'BLOCKED' : 'RECOMMENDED',
    action: multiplierBps === 0 ? 'SKIP' : multiplierBps < 10_000 ? 'REDUCED' : multiplierBps === 10_000 ? 'BASE' : 'ENHANCED',
    multiplierBps,
    recommendedAmountCents,
    projectedPositionBps,
    reasons: Object.freeze(reasons),
    constraints: Object.freeze(constraints),
    tranchePlan: Object.freeze(buildTranchePlan(recommendedAmountCents, multiplierBps, market.stage)),
    stale,
  })
}

function selectMarketMultiplier(
  method: InvestmentMethod,
  riskTolerance: RiskTolerance,
  market: OfficialMarketSnapshot,
  stale: boolean,
): RecommendationMultiplierBps {
  if (method === 'LONG_TERM_ADD' && (stale || market.ruleValidationStatus === 'UNVALIDATED')) return 0
  if (stale) return 10_000
  if (market.stage === 'INVALIDATED') return method === 'DCA' ? 5_000 : 0
  if (market.direction === 'SELL') return method === 'DCA' ? (market.stage === 'CONFIRMED' ? 5_000 : 7_500) : 0
  if (market.direction === 'CONFLICT') return method === 'DCA' ? 7_500 : 0
  if (method === 'LONG_TERM_ADD' && (market.direction !== 'BUY' || market.stage !== 'CONFIRMED')) return 0
  if (market.direction === 'BUY' && market.stage === 'CONFIRMED' && market.ruleValidationStatus !== 'UNVALIDATED') {
    return riskTolerance === 'CONSERVATIVE' ? 10_000 : 12_500
  }
  if (method === 'LONG_TERM_ADD' && market.direction !== 'BUY') return 0
  return 10_000
}

function calculateTargetGapLimit(input: PersonalizationInput): number {
  if (input.currentPositionBps >= input.targetPositionBps) return 0
  const targetValue = floorMulDiv(input.portfolioValueCents, input.targetPositionBps, 10_000)
  const currentValue = floorMulDiv(input.portfolioValueCents, input.currentPositionBps, 10_000)
  return targetValue - currentValue
}

function selectAffordableTier(
  requested: RecommendationMultiplierBps,
  baseCents: number,
  limitCents: number,
): RecommendationMultiplierBps {
  if (baseCents <= 0 || limitCents <= 0) return 0
  return TIERS.find((tier) => tier <= requested && floorMulDiv(baseCents, tier, 10_000) <= limitCents) ?? 0
}

function calculateProjectedPositionBps(input: PersonalizationInput, amountCents: number): number {
  const existingPositionCents = floorMulDiv(input.portfolioValueCents, input.currentPositionBps, 10_000)
  return Math.min(10_000, floorMulDiv(existingPositionCents + amountCents, 10_000, input.portfolioValueCents))
}

function floorMulDiv(left: number, right: number, denominator: number): number {
  return Number((BigInt(left) * BigInt(right)) / BigInt(denominator))
}

function buildConstraints(
  input: PersonalizationInput,
  hardLimit: number,
  targetLimit: number,
  singleLimit: number,
  stale: boolean,
): string[] {
  const constraints = [
    ...(hardLimit === input.cashLimitCents ? ['本期现金上限'] : []),
    ...(hardLimit === targetLimit ? ['目标仓位缺口'] : []),
    ...(hardLimit === singleLimit ? ['最大单次投入比例'] : []),
    ...(stale ? ['正式行情数据已过期，禁止增强投入'] : []),
  ]
  return [...new Set(constraints)]
}

function buildReasons(
  input: PersonalizationInput,
  market: OfficialMarketSnapshot,
  selected: RecommendationMultiplierBps,
  requested: RecommendationMultiplierBps,
  stale: boolean,
): string[] {
  return [
    `正式看板方向 ${market.direction}，阶段 ${market.stage}`,
    market.ruleValidationStatus === 'UNVALIDATED' ? '规则仍在研究期，不允许增强投入' : `规则验证状态 ${market.ruleValidationStatus}`,
    input.currentPositionBps >= input.targetPositionBps ? '当前仓位已达到目标仓位' : '当前仓位仍低于目标仓位',
    ...(stale ? ['数据过期，建议已保守降级'] : []),
    ...(selected < requested ? ['硬性资金或仓位约束将建议向下调整到可容纳档位'] : []),
  ]
}

function buildTranchePlan(amountCents: number, multiplier: RecommendationMultiplierBps, stage: SignalStage): RecommendationTranche[] {
  if (amountCents === 0) return []
  if (multiplier > 10_000 && stage === 'CONFIRMED') {
    const first = Math.floor(amountCents * 7_000 / 10_000)
    return [
      Object.freeze({ percentBps: 7_000, amountCents: first, condition: '按当前正式确认执行第一批' }),
      Object.freeze({ percentBps: 3_000, amountCents: amountCents - first, condition: '确认未失效且数据仍新鲜时执行' }),
    ]
  }
  return [Object.freeze({ percentBps: 10_000, amountCents, condition: '按既定长期计划执行；若数据质量下降则暂停' })]
}
