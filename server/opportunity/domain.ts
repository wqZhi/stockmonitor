/**
 * Pure domain contracts for Opportunity Radar.
 *
 * The opportunity lifecycle, source verification, market state, and extension
 * state are deliberately separate dimensions.  In particular, a verified
 * filing is not the same thing as a confirmed market reaction.
 */

export type OpportunityLifecycle =
  | 'INGESTED'
  | 'DUPLICATE'
  | 'REJECTED'
  | 'VERIFIED'
  | 'INCOMPLETE'
  | 'DISQUALIFIED'
  | 'QUALIFIED'
  | 'ACTIVE'
  | 'CLOSED'

export type SourceVerificationStatus = 'VERIFIED' | 'PARTIAL' | 'UNVERIFIED'

export type MarketState =
  | 'PENDING_DATA'
  | 'DELAYED'
  | 'UNCONFIRMED'
  | 'CONFIRMING'
  | 'CONFIRMED'
  | 'DIVERGING'

export type ExtensionState = 'UNKNOWN' | 'NOT_EXTENDED' | 'MOVING' | 'EXTENDED' | 'FADED'

export type CloseReason = 'EXPIRED' | 'INVALIDATED'

export type MarketFreshness = 'CURRENT' | 'DELAYED' | 'MISSING'

export interface EvidenceSpanInput {
  readonly sourceUrl: string
  readonly excerpt: string
  readonly startOffset: number
  readonly endOffset: number
  readonly fact?: string
}

export interface EvidenceSpan {
  readonly sourceUrl: string
  readonly excerpt: string
  readonly startOffset: number
  readonly endOffset: number
  readonly fact?: string
}

export interface OpportunityState {
  readonly lifecycle: OpportunityLifecycle
  readonly marketState: MarketState
  readonly extensionState: ExtensionState
  readonly closeReason: CloseReason | null
  readonly marketObservedAt: string | null
  readonly marketSequence: number | null
}

export type LifecycleTransition =
  | { readonly type: 'MARK_DUPLICATE' }
  | { readonly type: 'REJECT' }
  | { readonly type: 'VERIFY_SOURCE' }
  | { readonly type: 'MARK_INCOMPLETE' }
  | { readonly type: 'DISQUALIFY' }
  | { readonly type: 'QUALIFY' }
  | { readonly type: 'ACTIVATE' }
  | { readonly type: 'CLOSE'; readonly reason: CloseReason }

export interface MarketObservation {
  readonly observedAt: string
  readonly sequence: number
  readonly freshness: MarketFreshness
  readonly marketState: MarketState
  readonly extensionState: ExtensionState
}

export const OPPORTUNITY_LIFECYCLES = Object.freeze([
  'INGESTED', 'DUPLICATE', 'REJECTED', 'VERIFIED', 'INCOMPLETE',
  'DISQUALIFIED', 'QUALIFIED', 'ACTIVE', 'CLOSED',
] as const)

export const MARKET_STATES = Object.freeze([
  'PENDING_DATA', 'DELAYED', 'UNCONFIRMED', 'CONFIRMING', 'CONFIRMED', 'DIVERGING',
] as const)

export const EXTENSION_STATES = Object.freeze(['UNKNOWN', 'NOT_EXTENDED', 'MOVING', 'EXTENDED', 'FADED'] as const)

export function createEvidenceSpan(input: EvidenceSpanInput): EvidenceSpan {
  if (typeof input.sourceUrl !== 'string' || input.sourceUrl.trim().length === 0) {
    throw new Error('evidence sourceUrl must be a non-empty string')
  }
  if (typeof input.excerpt !== 'string' || input.excerpt.trim().length === 0) {
    throw new Error('evidence excerpt must be a non-empty string')
  }
  if (!Number.isSafeInteger(input.startOffset) || input.startOffset < 0) {
    throw new Error('evidence startOffset must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(input.endOffset) || input.endOffset < input.startOffset) {
    throw new Error('evidence endOffset must be a safe integer at or after startOffset')
  }
  if (input.fact !== undefined && (typeof input.fact !== 'string' || input.fact.trim().length === 0)) {
    throw new Error('evidence fact must be a non-empty string when supplied')
  }

  return Object.freeze({
    sourceUrl: input.sourceUrl,
    excerpt: input.excerpt,
    startOffset: input.startOffset,
    endOffset: input.endOffset,
    ...(input.fact === undefined ? {} : { fact: input.fact }),
  })
}

export function createInitialOpportunityState(lifecycle: OpportunityLifecycle = 'INGESTED'): OpportunityState {
  assertLifecycle(lifecycle)
  return freezeOpportunityState({
    lifecycle,
    marketState: 'PENDING_DATA',
    extensionState: 'UNKNOWN',
    closeReason: null,
    marketObservedAt: null,
    marketSequence: null,
  })
}

export function transitionLifecycle(state: OpportunityState, transition: LifecycleTransition): OpportunityState {
  assertOpportunityState(state)
  const current = state.lifecycle
  const target = targetLifecycle(current, transition)

  if (target === current) {
    if (transition.type === 'CLOSE' && state.closeReason !== transition.reason) {
      throw new Error('lifecycle transition is not idempotent for a different close reason')
    }
    return state
  }

  return freezeOpportunityState({
    ...state,
    lifecycle: target,
    closeReason: transition.type === 'CLOSE' ? transition.reason : state.closeReason,
  })
}

export function transitionMarketState(state: OpportunityState, observation: MarketObservation): OpportunityState {
  assertOpportunityState(state)
  if (state.lifecycle !== 'ACTIVE') throw new Error('market state can only change for an ACTIVE opportunity')
  assertMarketObservation(observation)

  if (state.marketSequence !== null) {
    if (observation.sequence < state.marketSequence || observation.observedAt < (state.marketObservedAt ?? '')) {
      throw new Error('out-of-order market data')
    }
    if (observation.sequence === state.marketSequence) {
      if (observation.observedAt === state.marketObservedAt
        && effectiveMarketState(observation) === state.marketState
        && effectiveExtensionState(observation) === state.extensionState) return state
      throw new Error('market data sequence was reused with different values')
    }
  }

  return freezeOpportunityState({
    ...state,
    marketState: effectiveMarketState(observation),
    extensionState: effectiveExtensionState(observation),
    marketObservedAt: observation.observedAt,
    marketSequence: observation.sequence,
  })
}

function targetLifecycle(current: OpportunityLifecycle, transition: LifecycleTransition): OpportunityLifecycle {
  switch (current) {
    case 'INGESTED':
      if (transition.type === 'MARK_DUPLICATE') return 'DUPLICATE'
      if (transition.type === 'REJECT') return 'REJECTED'
      if (transition.type === 'VERIFY_SOURCE') return 'VERIFIED'
      break
    case 'VERIFIED':
      if (transition.type === 'MARK_INCOMPLETE') return 'INCOMPLETE'
      if (transition.type === 'DISQUALIFY') return 'DISQUALIFIED'
      if (transition.type === 'QUALIFY') return 'QUALIFIED'
      break
    case 'QUALIFIED':
      if (transition.type === 'ACTIVATE') return 'ACTIVE'
      break
    case 'ACTIVE':
      if (transition.type === 'CLOSE') return 'CLOSED'
      break
    default:
      break
  }

  // Replaying an already-applied transition is intentionally a no-op.
  if (transition.type === 'MARK_DUPLICATE' && current === 'DUPLICATE') return current
  if (transition.type === 'REJECT' && current === 'REJECTED') return current
  if (transition.type === 'VERIFY_SOURCE' && current === 'VERIFIED') return current
  if (transition.type === 'MARK_INCOMPLETE' && current === 'INCOMPLETE') return current
  if (transition.type === 'DISQUALIFY' && current === 'DISQUALIFIED') return current
  if (transition.type === 'QUALIFY' && current === 'QUALIFIED') return current
  if (transition.type === 'ACTIVATE' && current === 'ACTIVE') return current
  if (transition.type === 'CLOSE' && current === 'CLOSED') return current

  throw new Error(`invalid lifecycle transition: ${current} -> ${transition.type}`)
}

function effectiveMarketState(observation: MarketObservation): MarketState {
  if (observation.freshness !== 'CURRENT') return 'DELAYED'
  if (observation.marketState === 'PENDING_DATA' || observation.marketState === 'DELAYED') return 'UNCONFIRMED'
  return observation.marketState
}

function effectiveExtensionState(observation: MarketObservation): ExtensionState {
  if (observation.freshness !== 'CURRENT') return 'UNKNOWN'
  if (observation.marketState === 'PENDING_DATA' || observation.marketState === 'DELAYED') return 'UNKNOWN'
  return observation.extensionState
}

function freezeOpportunityState(state: OpportunityState): OpportunityState {
  return Object.freeze({ ...state })
}

function assertLifecycle(value: unknown): asserts value is OpportunityLifecycle {
  if (!OPPORTUNITY_LIFECYCLES.includes(value as OpportunityLifecycle)) throw new Error('invalid opportunity lifecycle')
}

function assertOpportunityState(state: OpportunityState): void {
  assertLifecycle(state.lifecycle)
  if (!MARKET_STATES.includes(state.marketState)) throw new Error('invalid market state')
  if (!EXTENSION_STATES.includes(state.extensionState)) throw new Error('invalid extension state')
  if (state.lifecycle !== 'CLOSED' && state.closeReason !== null) throw new Error('closeReason requires CLOSED lifecycle')
  if (state.marketSequence !== null && !Number.isSafeInteger(state.marketSequence)) throw new Error('invalid market sequence')
  if (state.marketObservedAt !== null && Number.isNaN(Date.parse(state.marketObservedAt))) throw new Error('invalid market timestamp')
}

function assertMarketObservation(observation: MarketObservation): void {
  if (Number.isNaN(Date.parse(observation.observedAt))) throw new Error('invalid market timestamp')
  if (!Number.isSafeInteger(observation.sequence) || observation.sequence < 0) throw new Error('invalid market sequence')
  if (!['CURRENT', 'DELAYED', 'MISSING'].includes(observation.freshness)) throw new Error('invalid market freshness')
  if (!MARKET_STATES.includes(observation.marketState)) throw new Error('invalid market state')
  if (!EXTENSION_STATES.includes(observation.extensionState)) throw new Error('invalid extension state')
}
