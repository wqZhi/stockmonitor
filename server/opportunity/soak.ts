import { createHash } from 'node:crypto'

import {
  SqliteOpportunityRepository,
  type Opportunity,
  type OpportunityOutcome,
} from '../db/opportunity-repository.ts'
import {
  runOpportunityMarketCycle,
  type OpportunityMarketBarsProvider,
  type OpportunityMarketCycleSummary,
} from './market-worker.ts'
import {
  replayClinicalManifest,
  type ClinicalReplayItem,
  type ClinicalReplayManifest,
  type ClinicalReplaySummary,
} from './replay.ts'
import { normalizeSecSourceItem } from './sec-source.ts'

export interface RealTickerHistoricalSoakConfig {
  readonly repository: SqliteOpportunityRepository
  readonly provider: OpportunityMarketBarsProvider
  readonly manifest: ClinicalReplayManifest
  readonly sampleId: string
  readonly now: Date
  readonly tickerForCik: (cik: string) => string | null | undefined
}

export interface RealTickerHistoricalSoakSummary {
  readonly sampleId: string
  readonly ticker: string
  readonly replay: ClinicalReplaySummary
  readonly firstMarket: OpportunityMarketCycleSummary
  readonly secondMarket: OpportunityMarketCycleSummary
  readonly opportunity: Opportunity
  readonly outcomes: readonly OpportunityOutcome[]
}

const TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/

/**
 * Prove one reviewed SEC sample through the durable replay and historical
 * market path. The caller supplies an isolated repository and a fixed clock;
 * this function rejects unless the complete idempotency gate passes.
 */
export async function runRealTickerHistoricalSoak(
  config: RealTickerHistoricalSoakConfig,
): Promise<RealTickerHistoricalSoakSummary> {
  const now = validDate(config.now)
  const sample = selectQualifiedSample(config.manifest, config.sampleId)
  const source = normalizeSecSourceItem(sample.sourceItem)
  const manifestTicker = normalizeTicker(sample.ticker, 'manifest ticker')
  const mappedTicker = normalizeTicker(config.tickerForCik(source.cik), 'CIK mapping ticker')
  if (mappedTicker !== manifestTicker) {
    throw new Error(`CIK mapping ticker ${mappedTicker} does not match manifest ticker ${manifestTicker}`)
  }

  const isolatedManifest = singleSampleManifest(config.manifest, sample, config.sampleId, mappedTicker)
  const replay = replayClinicalManifest(config.repository, isolatedManifest, { now })
  if (replay.status !== 'COMPLETED' && replay.status !== 'ALREADY_COMPLETED') {
    throw new Error(`historical soak replay did not complete: ${replay.status}`)
  }
  if (replay.status === 'COMPLETED' && (replay.qualified !== 1 || replay.expectationMismatches.length > 0)) {
    throw new Error('historical soak replay did not reproduce the reviewed qualified result')
  }

  const opportunityId = `opportunity-${source.accessionNumber}`
  const targets = config.repository.listOpportunityMarketTargets(2, now.toISOString())
  if (targets.length !== 1 || targets[0]?.id !== opportunityId) {
    throw new Error('isolated soak repository must contain only the selected opportunity')
  }

  const firstMarket = await runOpportunityMarketCycle({
    repository: config.repository,
    provider: config.provider,
    now: () => new Date(now.getTime()),
  })
  const secondMarket = await runOpportunityMarketCycle({
    repository: config.repository,
    provider: config.provider,
    now: () => new Date(now.getTime()),
  })
  const opportunity = config.repository.findOpportunityById(opportunityId)
  if (!opportunity) throw new Error('historical soak did not produce an opportunity')
  const outcomes = Object.freeze([...config.repository.listOutcomes(opportunity.id)])

  assertPassesSoakGate(firstMarket, secondMarket, opportunity, outcomes)
  return Object.freeze({
    sampleId: config.sampleId,
    ticker: mappedTicker,
    replay,
    firstMarket,
    secondMarket,
    opportunity,
    outcomes,
  })
}

function selectQualifiedSample(manifest: ClinicalReplayManifest, sampleId: string): ClinicalReplayItem {
  if (typeof sampleId !== 'string' || sampleId.trim().length === 0) throw new Error('sampleId must be non-empty')
  const matches = manifest.items.filter((item) => item.sampleId === sampleId)
  if (matches.length !== 1) throw new Error('sampleId must match exactly one manifest item')
  const sample = matches[0]!
  if (sample.expected?.qualified !== true) throw new Error('sample must have expected.qualified=true')
  return sample
}

function singleSampleManifest(
  manifest: ClinicalReplayManifest,
  sample: ClinicalReplayItem,
  sampleId: string,
  ticker: string,
): ClinicalReplayManifest {
  const checkpointHash = createHash('sha256')
    .update(JSON.stringify({ manifestCheckpoint: manifest.checkpoint, sampleId, sample, ticker }))
    .digest('hex')
    .slice(0, 32)
  const item = Object.freeze({ ...sample, ticker })
  return Object.freeze({
    version: 1,
    checkpoint: `historical-soak-${checkpointHash}`,
    items: Object.freeze([item]),
  })
}

function assertPassesSoakGate(
  first: OpportunityMarketCycleSummary,
  second: OpportunityMarketCycleSummary,
  opportunity: Opportunity,
  outcomes: readonly OpportunityOutcome[],
): void {
  if (first.status !== 'COMPLETED' || !first.providerStatus.ok) {
    throw new Error('historical soak market provider did not complete successfully')
  }
  if (second.status !== 'COMPLETED' || !second.providerStatus.ok) {
    throw new Error('historical soak repeat market pass did not complete successfully')
  }
  if (first.opportunitiesSeen !== 1 || second.opportunitiesSeen !== 1) {
    throw new Error('historical soak market pass must contain exactly one opportunity')
  }
  if (opportunity.referencePrice === null) throw new Error('historical soak reference price is missing')
  if (outcomes.length !== 4 || outcomes.some((outcome) => outcome.status !== 'RESOLVED')) {
    throw new Error('historical soak must resolve all four outcomes')
  }
  if (
    second.opportunitiesActivated !== 0
    || second.opportunitiesUpdated !== 0
    || second.outcomesCreated !== 0
    || second.outcomesResolved !== 0
  ) {
    throw new Error('historical soak repeat market pass was not idempotent')
  }
}

function normalizeTicker(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} is unresolved`)
  const ticker = value.trim().toUpperCase()
  if (!TICKER_PATTERN.test(ticker)) throw new Error(`${label} is invalid`)
  return ticker
}

function validDate(value: Date): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error('now must be a valid Date')
  return new Date(value.getTime())
}
