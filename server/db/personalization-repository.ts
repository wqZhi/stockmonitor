import type { DatabaseSync } from 'node:sqlite'

import type { InvestmentMethod, RecommendationTranche, RiskTolerance } from '../personalization/decision.ts'

export interface StoredUserProfile {
  readonly investmentMethod: InvestmentMethod
  readonly baseContributionCents: number
  readonly portfolioValueCents: number
  readonly cashLimitCents: number
  readonly riskTolerance: RiskTolerance
  readonly maxSingleContributionBps: number | null
}

export interface StoredAssetPreference {
  readonly symbol: string
  readonly currentPositionBps: number
  readonly targetPositionBps: number
}

export interface StoredRecommendation {
  readonly id: string
  readonly requestId: string
  readonly symbol: string
  readonly generatedAt: string
  readonly status: 'RECOMMENDED' | 'BLOCKED'
  readonly action: 'SKIP' | 'REDUCED' | 'BASE' | 'ENHANCED'
  readonly multiplierBps: 0 | 5_000 | 7_500 | 10_000 | 12_500
  readonly recommendedAmountCents: number
  readonly projectedPositionBps: number
  readonly reasons: readonly string[]
  readonly constraints: readonly string[]
  readonly tranchePlan: readonly RecommendationTranche[]
  readonly inputSnapshot: Readonly<Record<string, unknown>>
  readonly marketSnapshot: Readonly<Record<string, unknown>>
  readonly ruleSnapshot: Readonly<Record<string, unknown>>
  readonly snapshotSha256: string
}

interface ProfileRow {
  investment_method: InvestmentMethod
  base_contribution_cents: number
  portfolio_value_cents: number
  cash_limit_cents: number
  risk_tolerance: RiskTolerance
  max_single_contribution_bps: number | null
}

interface PreferenceRow {
  symbol: string
  current_position_bps: number
  target_position_bps: number
}

interface RecommendationRow {
  id: string
  request_id: string
  symbol: string
  generated_at: string
  status: 'RECOMMENDED' | 'BLOCKED'
  action: 'SKIP' | 'REDUCED' | 'BASE' | 'ENHANCED'
  multiplier_bps: StoredRecommendation['multiplierBps']
  recommended_amount_cents: number
  projected_position_bps: number
  reasons_json: string
  constraints_json: string
  tranche_plan_json: string
  input_snapshot_json: string
  market_snapshot_json: string
  rule_snapshot_json: string
  snapshot_sha256: string
}

export class SqlitePersonalizationRepository {
  constructor(private readonly database: DatabaseSync) {}

  getDefaults(symbol: string): { profile?: StoredUserProfile; preference?: StoredAssetPreference } {
    const profileRow = this.database.prepare(`SELECT investment_method, base_contribution_cents,
      portfolio_value_cents, cash_limit_cents, risk_tolerance, max_single_contribution_bps
      FROM user_profiles WHERE id = 'local'`).get() as unknown as ProfileRow | undefined
    const preferenceRow = this.database.prepare(`SELECT symbol, current_position_bps, target_position_bps
      FROM user_asset_preferences WHERE profile_id = 'local' AND symbol = ?`).get(symbol) as unknown as PreferenceRow | undefined
    return Object.freeze({
      ...(profileRow ? { profile: mapProfile(profileRow) } : {}),
      ...(preferenceRow ? { preference: mapPreference(preferenceRow) } : {}),
    })
  }

  saveInputs(profile: StoredUserProfile, preference: StoredAssetPreference, updatedAt: string): void {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.database.prepare(`INSERT INTO user_profiles (
        id, investment_method, base_contribution_cents, portfolio_value_cents, cash_limit_cents,
        risk_tolerance, max_single_contribution_bps, updated_at
      ) VALUES ('local', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET investment_method = excluded.investment_method,
        base_contribution_cents = excluded.base_contribution_cents,
        portfolio_value_cents = excluded.portfolio_value_cents,
        cash_limit_cents = excluded.cash_limit_cents, risk_tolerance = excluded.risk_tolerance,
        max_single_contribution_bps = excluded.max_single_contribution_bps, updated_at = excluded.updated_at`).run(
        profile.investmentMethod, profile.baseContributionCents, profile.portfolioValueCents,
        profile.cashLimitCents, profile.riskTolerance, profile.maxSingleContributionBps, updatedAt,
      )
      this.database.prepare(`INSERT INTO user_asset_preferences (
        profile_id, symbol, current_position_bps, target_position_bps, updated_at
      ) VALUES ('local', ?, ?, ?, ?)
      ON CONFLICT(profile_id, symbol) DO UPDATE SET current_position_bps = excluded.current_position_bps,
        target_position_bps = excluded.target_position_bps, updated_at = excluded.updated_at`).run(
        preference.symbol, preference.currentPositionBps, preference.targetPositionBps, updatedAt,
      )
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  findRecommendationByRequestId(requestId: string): StoredRecommendation | undefined {
    const row = this.database.prepare('SELECT * FROM action_recommendations WHERE request_id = ?').get(requestId) as unknown as RecommendationRow | undefined
    return row ? mapRecommendation(row) : undefined
  }

  findLatestRecommendation(symbol: string): StoredRecommendation | undefined {
    const row = this.database.prepare(`SELECT * FROM action_recommendations WHERE symbol = ?
      ORDER BY generated_at DESC, rowid DESC LIMIT 1`).get(symbol) as unknown as RecommendationRow | undefined
    return row ? mapRecommendation(row) : undefined
  }

  saveRecommendation(recommendation: StoredRecommendation): StoredRecommendation {
    const existing = this.findRecommendationByRequestId(recommendation.requestId)
    if (existing) return existing
    this.database.prepare(`INSERT INTO action_recommendations (
      id, request_id, symbol, generated_at, status, action, multiplier_bps,
      recommended_amount_cents, projected_position_bps, reasons_json, constraints_json,
      tranche_plan_json, input_snapshot_json, market_snapshot_json, rule_snapshot_json, snapshot_sha256
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      recommendation.id, recommendation.requestId, recommendation.symbol, recommendation.generatedAt,
      recommendation.status, recommendation.action, recommendation.multiplierBps,
      recommendation.recommendedAmountCents, recommendation.projectedPositionBps,
      JSON.stringify(recommendation.reasons), JSON.stringify(recommendation.constraints),
      JSON.stringify(recommendation.tranchePlan), JSON.stringify(recommendation.inputSnapshot),
      JSON.stringify(recommendation.marketSnapshot), JSON.stringify(recommendation.ruleSnapshot), recommendation.snapshotSha256,
    )
    return this.findRecommendationByRequestId(recommendation.requestId) as StoredRecommendation
  }

  persistInputsAndRecommendation(
    profile: StoredUserProfile,
    preference: StoredAssetPreference,
    recommendation: StoredRecommendation,
    updatedAt: string,
  ): StoredRecommendation {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.findRecommendationByRequestId(recommendation.requestId)
      if (existing) {
        this.database.exec('COMMIT')
        return existing
      }
      this.upsertInputs(profile, preference, updatedAt)
      this.insertRecommendation(recommendation)
      this.database.exec('COMMIT')
      return this.findRecommendationByRequestId(recommendation.requestId) as StoredRecommendation
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private upsertInputs(profile: StoredUserProfile, preference: StoredAssetPreference, updatedAt: string): void {
    this.database.prepare(`INSERT INTO user_profiles (
      id, investment_method, base_contribution_cents, portfolio_value_cents, cash_limit_cents,
      risk_tolerance, max_single_contribution_bps, updated_at
    ) VALUES ('local', ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET investment_method = excluded.investment_method,
      base_contribution_cents = excluded.base_contribution_cents,
      portfolio_value_cents = excluded.portfolio_value_cents,
      cash_limit_cents = excluded.cash_limit_cents, risk_tolerance = excluded.risk_tolerance,
      max_single_contribution_bps = excluded.max_single_contribution_bps, updated_at = excluded.updated_at`).run(
      profile.investmentMethod, profile.baseContributionCents, profile.portfolioValueCents,
      profile.cashLimitCents, profile.riskTolerance, profile.maxSingleContributionBps, updatedAt,
    )
    this.database.prepare(`INSERT INTO user_asset_preferences (
      profile_id, symbol, current_position_bps, target_position_bps, updated_at
    ) VALUES ('local', ?, ?, ?, ?)
    ON CONFLICT(profile_id, symbol) DO UPDATE SET current_position_bps = excluded.current_position_bps,
      target_position_bps = excluded.target_position_bps, updated_at = excluded.updated_at`).run(
      preference.symbol, preference.currentPositionBps, preference.targetPositionBps, updatedAt,
    )
  }

  private insertRecommendation(recommendation: StoredRecommendation): void {
    this.database.prepare(`INSERT INTO action_recommendations (
      id, request_id, symbol, generated_at, status, action, multiplier_bps,
      recommended_amount_cents, projected_position_bps, reasons_json, constraints_json,
      tranche_plan_json, input_snapshot_json, market_snapshot_json, rule_snapshot_json, snapshot_sha256
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      recommendation.id, recommendation.requestId, recommendation.symbol, recommendation.generatedAt,
      recommendation.status, recommendation.action, recommendation.multiplierBps,
      recommendation.recommendedAmountCents, recommendation.projectedPositionBps,
      JSON.stringify(recommendation.reasons), JSON.stringify(recommendation.constraints),
      JSON.stringify(recommendation.tranchePlan), JSON.stringify(recommendation.inputSnapshot),
      JSON.stringify(recommendation.marketSnapshot), JSON.stringify(recommendation.ruleSnapshot), recommendation.snapshotSha256,
    )
  }
}

function mapProfile(row: ProfileRow): StoredUserProfile {
  return Object.freeze({ investmentMethod: row.investment_method, baseContributionCents: row.base_contribution_cents,
    portfolioValueCents: row.portfolio_value_cents, cashLimitCents: row.cash_limit_cents,
    riskTolerance: row.risk_tolerance, maxSingleContributionBps: row.max_single_contribution_bps })
}

function mapPreference(row: PreferenceRow): StoredAssetPreference {
  return Object.freeze({ symbol: row.symbol, currentPositionBps: row.current_position_bps, targetPositionBps: row.target_position_bps })
}

function mapRecommendation(row: RecommendationRow): StoredRecommendation {
  return Object.freeze({
    id: row.id, requestId: row.request_id, symbol: row.symbol, generatedAt: row.generated_at,
    status: row.status, action: row.action, multiplierBps: row.multiplier_bps,
    recommendedAmountCents: row.recommended_amount_cents, projectedPositionBps: row.projected_position_bps,
    reasons: freezeJsonArray<string>(row.reasons_json), constraints: freezeJsonArray<string>(row.constraints_json),
    tranchePlan: freezeJsonArray<RecommendationTranche>(row.tranche_plan_json),
    inputSnapshot: freezeJsonObject(row.input_snapshot_json), marketSnapshot: freezeJsonObject(row.market_snapshot_json),
    ruleSnapshot: freezeJsonObject(row.rule_snapshot_json), snapshotSha256: row.snapshot_sha256,
  })
}

function freezeJsonArray<T>(json: string): readonly T[] {
  const parsed = JSON.parse(json) as T[]
  return Object.freeze(parsed.map((value) => typeof value === 'object' && value !== null ? Object.freeze(value) : value))
}

function freezeJsonObject(json: string): Readonly<Record<string, unknown>> {
  return Object.freeze(JSON.parse(json) as Record<string, unknown>)
}
