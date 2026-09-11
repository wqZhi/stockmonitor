import { getNyseSessionWindow } from '../market/nyse-calendar.ts'
import type { MarketBar } from '../providers/types.ts'
import type { ExtensionState, MarketFreshness, MarketState } from './domain.ts'

export const OPPORTUNITY_MARKET_RULE_VERSION = 'opportunity-market-v1'
export const OPPORTUNITY_MARKET_DEFAULT_MAX_AGE_SECONDS = 60 * 60

export interface OpportunityMarketAssessmentInput {
  readonly eventAt: string
  readonly candidateBars: readonly MarketBar[]
  readonly spyBars: readonly MarketBar[]
  readonly now: Date
  readonly declaredDelaySeconds: number
  readonly maxAgeSeconds?: number
}

export interface OpportunityMarketAssessment {
  readonly ruleVersion: typeof OPPORTUNITY_MARKET_RULE_VERSION
  readonly eventAt: string
  readonly observedAt: string
  readonly sequence: number
  readonly marketDataAt: string | null
  readonly freshness: MarketFreshness
  readonly referencePrice: number | null
  readonly referencePriceAt: string | null
  readonly referenceSpyPrice: number | null
  readonly currentPrice: number | null
  readonly currentPriceAt: string | null
  readonly currentSpyPrice: number | null
  readonly candidateReturnPct: number | null
  readonly spyReturnPct: number | null
  readonly spyAdjustedReturnPct: number | null
  readonly postEventBars: number
  readonly marketState: MarketState
  readonly extensionState: ExtensionState
  readonly reason: string
}

interface NormalizedBar {
  readonly timestamp: string
  readonly timestampMs: number
  readonly endMs: number
  readonly close: number
}

const newYorkDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})

/**
 * Project candidate/SPY bars into a conservative market-state observation.
 * All bars are clipped to `now` and to regular NYSE sessions before any
 * comparison, so a replay cannot accidentally use future or extended-hours
 * data as confirmation.
 */
export function assessOpportunityMarket(input: OpportunityMarketAssessmentInput): OpportunityMarketAssessment {
  const eventAt = normalizeTimestamp(input.eventAt, 'eventAt')
  const nowMs = input.now instanceof Date ? input.now.getTime() : Number.NaN
  if (!Number.isFinite(nowMs)) throw new Error('now must be a valid Date')
  if (!Number.isFinite(input.declaredDelaySeconds) || input.declaredDelaySeconds < 0) {
    throw new Error('declaredDelaySeconds must be non-negative')
  }
  const maxAgeSeconds = input.maxAgeSeconds ?? OPPORTUNITY_MARKET_DEFAULT_MAX_AGE_SECONDS
  if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) throw new Error('maxAgeSeconds must be positive')

  const eventMs = Date.parse(eventAt)
  const candidate = regularBars(input.candidateBars, nowMs)
  const spy = regularBars(input.spyBars, nowMs)
  const candidateReference = latestCompletedAtOrBefore(candidate, eventMs)
  const spyReference = latestCompletedAtOrBefore(spy, eventMs)
  const referenceAtMs = candidateReference && spyReference
    ? Math.min(candidateReference.timestampMs, spyReference.timestampMs)
    : Number.NaN
  const referenceCandidate = Number.isFinite(referenceAtMs) ? latestAtOrBefore(candidate, referenceAtMs) : undefined
  const referenceSpy = Number.isFinite(referenceAtMs) ? latestAtOrBefore(spy, referenceAtMs) : undefined

  const candidateLatest = candidate.at(-1)
  const spyLatest = spy.at(-1)
  const commonLatestMs = candidateLatest && spyLatest
    ? Math.min(candidateLatest.timestampMs, spyLatest.timestampMs, nowMs)
    : Number.NaN
  const currentCandidate = Number.isFinite(commonLatestMs) ? latestAtOrBefore(candidate, commonLatestMs) : undefined
  const currentSpy = Number.isFinite(commonLatestMs) ? latestAtOrBefore(spy, commonLatestMs) : undefined
  const marketDataAt = currentCandidate && currentSpy
    ? new Date(Math.min(currentCandidate.timestampMs, currentSpy.timestampMs)).toISOString()
    : null
  const latestDataMs = marketDataAt ? Date.parse(marketDataAt) : Number.NaN
  const freshness = !referenceCandidate || !referenceSpy || !currentCandidate || !currentSpy
    ? 'MISSING'
    : input.declaredDelaySeconds > 0
      ? 'DELAYED'
      : nowMs - latestDataMs > maxAgeSeconds * 1_000
        ? 'MISSING'
        : 'CURRENT'

  const postEventBars = Number.isFinite(commonLatestMs)
    ? candidate.filter((bar) => bar.timestampMs > eventMs && bar.timestampMs <= commonLatestMs).length
    : 0
  const candidateReturnPct = referenceCandidate && currentCandidate
    ? percentChange(currentCandidate.close, referenceCandidate.close)
    : null
  const spyReturnPct = referenceSpy && currentSpy
    ? percentChange(currentSpy.close, referenceSpy.close)
    : null
  const spyAdjustedReturnPct = candidateReturnPct !== null && spyReturnPct !== null
    ? round(candidateReturnPct - spyReturnPct, 2)
    : null
  const marketState = classifyMarketState(freshness, postEventBars, candidateReturnPct, spyAdjustedReturnPct)
  const extensionState = classifyExtensionState(freshness, marketState)
  const observedAt = marketDataAt ?? eventAt
  const sequence = Date.parse(observedAt)

  return Object.freeze({
    ruleVersion: OPPORTUNITY_MARKET_RULE_VERSION,
    eventAt,
    observedAt,
    sequence,
    marketDataAt,
    freshness,
    referencePrice: referenceCandidate?.close ?? null,
    referencePriceAt: referenceCandidate?.timestamp ?? null,
    referenceSpyPrice: referenceSpy?.close ?? null,
    currentPrice: currentCandidate?.close ?? null,
    currentPriceAt: currentCandidate?.timestamp ?? null,
    currentSpyPrice: currentSpy?.close ?? null,
    candidateReturnPct,
    spyReturnPct,
    spyAdjustedReturnPct,
    postEventBars,
    marketState,
    extensionState,
    reason: assessmentReason(freshness, marketState, postEventBars),
  })
}

function regularBars(bars: readonly MarketBar[], nowMs: number): readonly NormalizedBar[] {
  return Object.freeze(bars
    .flatMap((bar) => {
      if (!isValidBar(bar)) return []
      const timestampMs = Date.parse(bar.timestamp)
      if (timestampMs + FIVE_MINUTES_MS > nowMs) return []
      const timestamp = new Date(timestampMs).toISOString()
      const date = toNewYorkDate(timestamp)
      const window = getNyseSessionWindow(date)
      if (!window || timestampMs < Date.parse(window.openAt) || timestampMs + FIVE_MINUTES_MS > Date.parse(window.closeAt)) return []
      return [{ timestamp, timestampMs, endMs: timestampMs + FIVE_MINUTES_MS, close: bar.close }]
    })
    .sort((left, right) => left.timestampMs - right.timestampMs)
    .filter((bar, index, values) => index === 0 || values[index - 1]?.timestampMs !== bar.timestampMs)
  )
}

function latestAtOrBefore(bars: readonly NormalizedBar[], timestampMs: number): NormalizedBar | undefined {
  if (!Number.isFinite(timestampMs)) return undefined
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]
    if (bar && bar.timestampMs <= timestampMs) return bar
  }
  return undefined
}

function latestCompletedAtOrBefore(bars: readonly NormalizedBar[], timestampMs: number): NormalizedBar | undefined {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]
    if (bar && bar.endMs <= timestampMs) return bar
  }
  return undefined
}

function classifyMarketState(
  freshness: MarketFreshness,
  postEventBars: number,
  candidateReturnPct: number | null,
  spyAdjustedReturnPct: number | null,
): MarketState {
  if (freshness !== 'CURRENT') return 'DELAYED'
  if (postEventBars < 1 || candidateReturnPct === null || spyAdjustedReturnPct === null) return 'UNCONFIRMED'
  if (spyAdjustedReturnPct <= -1) return 'DIVERGING'
  if (candidateReturnPct >= 5 && spyAdjustedReturnPct >= 2 && postEventBars >= 3) return 'CONFIRMED'
  if (candidateReturnPct >= 2 && spyAdjustedReturnPct >= 1) return 'CONFIRMING'
  return 'UNCONFIRMED'
}

function classifyExtensionState(freshness: MarketFreshness, marketState: MarketState): ExtensionState {
  if (freshness !== 'CURRENT') return 'UNKNOWN'
  if (marketState === 'CONFIRMED') return 'EXTENDED'
  if (marketState === 'CONFIRMING') return 'MOVING'
  if (marketState === 'DIVERGING') return 'FADED'
  return 'NOT_EXTENDED'
}

function assessmentReason(freshness: MarketFreshness, marketState: MarketState, postEventBars: number): string {
  if (freshness === 'MISSING') return 'MARKET_DATA_MISSING_OR_STALE'
  if (freshness === 'DELAYED') return 'MARKET_DATA_DECLARED_DELAYED'
  if (postEventBars < 1) return 'NO_POST_EVENT_BAR'
  if (marketState === 'DIVERGING') return 'CANDIDATE_UNDERPERFORMS_SPY'
  if (marketState === 'CONFIRMED') return 'RELATIVE_MOVE_CONFIRMED'
  if (marketState === 'CONFIRMING') return 'RELATIVE_MOVE_CONFIRMING'
  return 'RELATIVE_MOVE_UNCONFIRMED'
}

function isValidBar(bar: MarketBar): boolean {
  return typeof bar.timestamp === 'string'
    && Number.isFinite(Date.parse(bar.timestamp))
    && Number.isFinite(bar.close)
    && bar.close > 0
}

function toNewYorkDate(timestamp: string): string {
  const parts = newYorkDateFormatter.formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function normalizeTimestamp(value: string, name: string): string {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a valid timestamp`)
  return new Date(parsed).toISOString()
}

function percentChange(current: number, previous: number): number {
  return round(((current / previous) - 1) * 100, 2)
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round((value + Number.EPSILON) * scale) / scale
}

const FIVE_MINUTES_MS = 5 * 60 * 1_000
