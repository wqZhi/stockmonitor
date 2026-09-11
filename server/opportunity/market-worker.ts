import { createHash } from 'node:crypto'

import {
  SqliteOpportunityRepository,
  type OpportunityMarketTarget,
} from '../db/opportunity-repository.ts'
import type { BarsBySymbol, MarketBar, ProviderResult, ProviderStatus } from '../providers/types.ts'
import { assessOpportunityMarket, type OpportunityMarketAssessment } from './market.ts'
import { resolveOpportunityOutcome } from './outcomes.ts'

export interface OpportunityMarketBarsProvider {
  readonly getBars: (
    symbols: readonly string[],
    timeframe: '5Min',
    start: Date,
    end: Date,
  ) => Promise<ProviderResult<BarsBySymbol>>
}

export interface OpportunityMarketCycleConfig {
  readonly repository: SqliteOpportunityRepository
  readonly provider: OpportunityMarketBarsProvider
  readonly now?: () => Date
  readonly limit?: number
}

export interface OpportunityMarketCycleSummary {
  readonly status: 'COMPLETED' | 'DEGRADED'
  readonly generatedAt: string
  readonly providerStatus: ProviderStatus
  readonly opportunitiesSeen: number
  readonly opportunitiesActivated: number
  readonly opportunitiesUpdated: number
  readonly delayed: number
  readonly missing: number
  readonly outcomesCreated: number
  readonly outcomesResolved: number
  readonly errors: readonly string[]
}

const SPY = 'SPY'
const OUTCOME_HORIZONS = Object.freeze(['1H', 'CLOSE', '1D', '5D'] as const)
const OUTCOME_METHOD_VERSION = 'opportunity-market-v1'
const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1_000
// Alpaca Basic can query historical SIP only when the end time is at least
// fifteen minutes old. Keep one extra second as a clock-skew/endpoint-boundary
// margin while preserving the declared delayed-15m contract.
const BASIC_SIP_END_MARGIN_MS = (15 * 60 * 1_000) + 1_000

/** Run one local, bounded market-data pass for already-qualified opportunities. */
export async function runOpportunityMarketCycle(config: OpportunityMarketCycleConfig): Promise<OpportunityMarketCycleSummary> {
  const now = config.now?.() ?? new Date()
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error('now must be a valid Date')
  const generatedAt = now.toISOString()
  const targets = config.repository.listOpportunityMarketTargets(config.limit ?? 100, generatedAt)
  const symbols = [...new Set(targets.flatMap((target) => [target.ticker, SPY]))]
  const fetched: ProviderFetchResult = targets.length === 0
    ? Object.freeze({ status: emptyProviderStatus(generatedAt) })
    : await fetchStatus(config.provider, symbols, targets, now)
  const providerStatus = fetched.status
  const providerData = fetched.data

  let opportunitiesActivated = 0
  let opportunitiesUpdated = 0
  let delayed = 0
  let missing = 0
  let outcomesCreated = 0
  let outcomesResolved = 0
  const errors: string[] = []

  for (const target of targets) {
    try {
      const assessment = assessOpportunityMarket({
        eventAt: target.eventAcceptedAt,
        candidateBars: providerData?.[target.ticker] ?? [],
        spyBars: providerData?.[SPY] ?? [],
        now,
        declaredDelaySeconds: declaredDelaySeconds(providerStatus),
      })
      if (assessment.marketState === 'DELAYED') delayed += 1
      if (assessment.freshness === 'MISSING') missing += 1
      const result = persistAssessment(
        config.repository,
        target,
        assessment,
        providerData?.[target.ticker] ?? [],
        providerData?.[SPY] ?? [],
        generatedAt,
        providerStatus,
      )
      if (result.activated) opportunitiesActivated += 1
      if (result.updated) opportunitiesUpdated += 1
      outcomesCreated += result.outcomesCreated
      outcomesResolved += result.outcomesResolved
    } catch (error) {
      errors.push(`${target.id}: ${boundedError(error)}`)
    }
  }

  return Object.freeze({
    status: !providerStatus.ok || errors.length > 0 ? 'DEGRADED' : 'COMPLETED',
    generatedAt,
    providerStatus,
    opportunitiesSeen: targets.length,
    opportunitiesActivated,
    opportunitiesUpdated,
    delayed,
    missing,
    outcomesCreated,
    outcomesResolved,
    errors: Object.freeze(errors),
  })
}

interface ProviderFetchResult {
  readonly data?: BarsBySymbol
  readonly status: ProviderStatus
}

async function fetchStatus(
  provider: OpportunityMarketBarsProvider,
  symbols: readonly string[],
  targets: readonly OpportunityMarketTarget[],
  now: Date,
): Promise<ProviderFetchResult> {
  const earliest = Math.min(...targets.map((target) => Date.parse(target.eventAcceptedAt)))
  const start = new Date(Math.max(now.getTime() - MAX_LOOKBACK_MS, earliest - LOOKBACK_MS))
  const providerEnd = new Date(now.getTime() - BASIC_SIP_END_MARGIN_MS)
  try {
    const result = await provider.getBars(symbols, '5Min', start, providerEnd)
    return Object.freeze({ data: result.data, status: result.status })
  } catch (error) {
    return Object.freeze({ status: {
      id: 'alpaca' as const, label: 'Market provider', ok: false, cadence: 'delayed-15m' as const, message: boundedError(error),
    } })
  }
}

function persistAssessment(
  repository: SqliteOpportunityRepository,
  target: OpportunityMarketTarget,
  assessment: OpportunityMarketAssessment,
  candidateBars: readonly MarketBar[],
  spyBars: readonly MarketBar[],
  recordedAt: string,
  providerStatus: ProviderStatus,
): Readonly<{ activated: boolean; updated: boolean; outcomesCreated: number; outcomesResolved: number }> {
  if (assessment.referencePrice !== null && assessment.referencePriceAt !== null) {
    repository.setOpportunityReferencePrice({
      opportunityId: target.id,
      referencePrice: assessment.referencePrice,
      referencePriceAt: assessment.referencePriceAt,
      recordedAt,
    })
  }

  const activated = target.lifecycle === 'QUALIFIED'
  const transitionKey = `${target.id}:market:${assessment.sequence}`
  const assessmentSnapshot = JSON.stringify({ assessment })
  const stateChange = repository.appendStateChange({
    id: `state-${sha256(transitionKey).slice(0, 40)}`,
    opportunityId: target.id,
    transitionKey,
    fromLifecycle: target.lifecycle,
    toLifecycle: 'ACTIVE',
    fromMarketState: target.marketState,
    toMarketState: assessment.marketState,
    fromExtensionState: target.extensionState,
    toExtensionState: assessment.extensionState,
    trigger: 'MARKET_REACTION',
    reason: assessment.reason,
    marketDataAt: assessment.marketDataAt,
    recordedAt,
    ruleVersion: assessment.ruleVersion,
    snapshotJson: JSON.stringify({ assessment, providerStatus }),
    snapshotSha256: sha256(assessmentSnapshot),
  })

  let outcomesCreated = 0
  let outcomesResolved = 0
  for (const horizon of OUTCOME_HORIZONS) {
    const outcome = repository.appendOutcome({
      opportunityId: target.id,
      horizon,
      status: 'PENDING',
      methodVersion: OUTCOME_METHOD_VERSION,
      createdAt: recordedAt,
    })
    if (outcome.inserted) outcomesCreated += 1
    if (outcome.outcome.status === 'PENDING' && assessment.referencePrice !== null && assessment.referenceSpyPrice !== null) {
      const resolution = resolveOpportunityOutcome({
        horizon,
        eventAt: target.eventAcceptedAt,
        referencePrice: assessment.referencePrice,
        referenceSpyPrice: assessment.referenceSpyPrice,
        candidateBars,
        spyBars,
        now: new Date(recordedAt),
      })
      if (resolution && repository.resolveOutcome({
        opportunityId: target.id,
        horizon,
        resolvedAt: resolution.resolvedAt,
        targetDataAt: resolution.targetDataAt,
        returnPct: resolution.returnPct,
        spyAdjustedReturnPct: resolution.spyAdjustedReturnPct,
      })) outcomesResolved += 1
    }
  }
  return Object.freeze({ activated, updated: stateChange.inserted, outcomesCreated, outcomesResolved })
}

function declaredDelaySeconds(status: ProviderStatus): number {
  if (status.cadence === 'delayed-15m') return 15 * 60
  return 1
}

function emptyProviderStatus(updatedAt: string): ProviderStatus {
  return {
    id: 'alpaca', label: 'No market targets', ok: true, cadence: 'context', message: '没有待评估候选', updatedAt,
  }
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'market cycle failed'
  return message.slice(0, 500)
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
