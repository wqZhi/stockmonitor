import type { RuleConfig } from '../config/rules.ts'
import type { RegimeAssessment } from '../../src/data/regime.ts'
import type { Direction, SectorVote, SignalStage } from '../../src/types.ts'

export interface RawSignal {
  direction: Direction
  stage: SignalStage
  buyEvidence: number
  sellEvidence: number
}

export interface PreviousSignalState {
  direction: Direction
  stage: SignalStage
  /** Market watermark and votes captured when this state was persisted. */
  marketDataAt?: string
  votes?: readonly SectorVote[]
}

export interface PreviousSignalRecord extends PreviousSignalState {
  loggedAt: string
}

export interface StageContext {
  isFresh: boolean
  confirmationAllowed?: boolean
  marketDataAt?: string
  regime?: RegimeAssessment
  vwapDistance?: number
  volatilityVote: SectorVote
  rotationVote: SectorVote
  breadthVote: SectorVote
}

export interface ResolvedSignal {
  direction: Direction
  stage: SignalStage
}

export type ConfirmationConditionId =
  | 'VWAP'
  | 'VOLATILITY_RELIEF'
  | 'ROTATION_OR_BREADTH'
  | 'ROTATION'
  | 'BREADTH'

export interface EvaluatedConfirmationCondition {
  readonly id: ConfirmationConditionId
  readonly met: boolean
}

/** Returns the effective number of post-Setup checks required for this context. */
export function requiredConfirmationCount(
  direction: Direction,
  context: StageContext,
  rules: RuleConfig,
  availableChecks = 3,
): number {
  const requiresFullConfirmation = direction === 'BUY'
    && (context.regime?.regime === 'DOWNTREND' || context.regime?.regime === 'HIGH_VOL_RISK_OFF')
  return Math.max(rules.confirmation.requiredCount, requiresFullConfirmation ? availableChecks : 0)
}

/** Evaluates the exact snapshot predicates used to cross the confirmation threshold. */
export function evaluateConfirmationConditions(
  direction: Direction,
  context: StageContext,
  previous?: PreviousSignalState,
): readonly EvaluatedConfirmationCondition[] {
  const hasNewMarketData = !previous?.marketDataAt
    || !context.marketDataAt
    || previous.marketDataAt !== context.marketDataAt
  const previousVote = (sector: SectorVote['sector']): SectorVote | undefined =>
    previous?.votes?.find((vote) => vote.sector === sector)
  const previousPriceVote = previousVote('price')
  const previousVolatilityVote = previousVote('volatility')
  const previousRotationVote = previousVote('rotation')
  const previousBreadthVote = previousVote('breadth')
  const hasImproved = (current: SectorVote, prior: SectorVote | undefined, directionOfImprovement: 'up' | 'down') => {
    if (!hasNewMarketData || current.value === undefined || prior?.value === undefined) return false
    return directionOfImprovement === 'up' ? current.value > prior.value : current.value < prior.value
  }

  if (direction === 'BUY') {
    return [
      {
        id: 'VWAP',
        met: hasNewMarketData
          && context.vwapDistance !== undefined
          && context.vwapDistance > 0
          && (previousPriceVote?.vwapDistance === undefined || previousPriceVote.vwapDistance <= 0),
      },
      {
        id: 'VOLATILITY_RELIEF',
        met: hasImproved(context.volatilityVote, previousVolatilityVote, 'down'),
      },
      {
        id: 'ROTATION_OR_BREADTH',
        met: hasImproved(context.rotationVote, previousRotationVote, 'up')
          || hasImproved(context.breadthVote, previousBreadthVote, 'up'),
      },
    ]
  }

  if (direction === 'SELL') {
    return [
      {
        id: 'VWAP',
        met: hasNewMarketData
          && context.vwapDistance !== undefined
          && context.vwapDistance < 0
          && (previousPriceVote?.vwapDistance === undefined || previousPriceVote.vwapDistance >= 0),
      },
      { id: 'ROTATION', met: hasImproved(context.rotationVote, previousRotationVote, 'down') },
      { id: 'BREADTH', met: hasImproved(context.breadthVote, previousBreadthVote, 'down') },
    ]
  }

  return []
}

/**
 * Confirmation candidates are a deliberately conservative subset of PRD 7.2.3.
 * Each improvement is compared with the last persisted Setup observation, so a
 * repeated snapshot cannot manufacture a confirmation. Volatility "receding" is
 * measured as a lower numeric reading than Setup; without both values we do not
 * claim relief.
 */
export function countConfirmations(
  direction: Direction,
  context: StageContext,
  previous?: PreviousSignalState,
): number {
  return evaluateConfirmationConditions(direction, context, previous).filter(({ met }) => met).length
}

/**
 * Turns the per-tick vote count (`raw`) into the persisted stage, using the asset's
 * last logged state so SETUP -> CONFIRMED / INVALIDATED can only happen in context.
 * Without `previous`, or when `previous` was never actionable, CONFIRMED and
 * INVALIDATED are unreachable — matching "no independent confirmation, no CONFIRMED".
 */
export function resolveStage(
  raw: RawSignal,
  previous: PreviousSignalState | undefined,
  context: StageContext,
  rules: RuleConfig,
): ResolvedSignal {
  const wasActionable = previous?.stage === 'SETUP' || previous?.stage === 'CONFIRMED'
  const confirmationAllowed = context.confirmationAllowed ?? context.isFresh

  if (wasActionable && previous) {
    const opposingCount = raw.direction === 'BUY'
      ? raw.sellEvidence
      : raw.direction === 'SELL'
        ? raw.buyEvidence
        : Math.max(raw.buyEvidence, raw.sellEvidence)

    const invalidated = !confirmationAllowed
      || raw.direction !== previous.direction
      || raw.stage !== 'SETUP'
      || opposingCount >= rules.invalidation.opposingSectorCount

    if (invalidated) {
      return { direction: previous.direction, stage: 'INVALIDATED' }
    }

    // Once confirmed, keep the active episode until an explicit safety condition
    // invalidates it. Re-running the Setup checks against the latest confirmed
    // snapshot would discard the original Setup baseline and silently downgrade
    // a live signal to SETUP on the next tick.
    if (previous.stage === 'CONFIRMED') {
      return { direction: previous.direction, stage: 'CONFIRMED' }
    }

    const checks = evaluateConfirmationConditions(raw.direction, context, previous)
    const confirmations = checks.filter(({ met }) => met).length
    const priceActionConfirmed = checks.find(({ id }) => id === 'VWAP')?.met === true
    const eventWindow = context.regime?.regime === 'EVENT_WINDOW'
    const requiredCount = requiredConfirmationCount(raw.direction, context, rules, checks.length)
    return {
      direction: raw.direction,
      stage: !eventWindow && confirmations >= requiredCount && priceActionConfirmed ? 'CONFIRMED' : 'SETUP',
    }
  }

  if (!confirmationAllowed && raw.stage === 'SETUP') {
    return { direction: raw.direction, stage: 'WATCH' }
  }

  return { direction: raw.direction, stage: raw.stage }
}

/**
 * PRD 7.1.4: real-time values wobbling near a threshold must not repeatedly flip the
 * displayed state. If a candidate transition arrives before `cooldownMinutes` have
 * elapsed since the last logged change, freeze the display at the previous state —
 * this also naturally prevents recordSignalTransition from re-logging it.
 */
export function applyCooldown(
  candidate: ResolvedSignal,
  previous: PreviousSignalRecord | undefined,
  cooldownMinutes: number,
  now: Date,
): ResolvedSignal {
  if (!previous) return candidate
  if (candidate.direction === previous.direction && candidate.stage === previous.stage) return candidate

  // Safety transitions must be visible immediately. Cooldown only debounces
  // ordinary maturity changes; it must never hide stale data or an invalidation.
  if (candidate.stage === 'INVALIDATED') return candidate

  const elapsedMinutes = (now.getTime() - new Date(previous.loggedAt).getTime()) / 60_000
  if (elapsedMinutes < cooldownMinutes) {
    return { direction: previous.direction, stage: previous.stage }
  }

  return candidate
}
