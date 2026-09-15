/**
 * Resolves what a candidate actually did after it was ranked.
 *
 * Entry is the close of the session that produced the ranking, because that is the
 * earliest price a reader of the list could have acted on — the list is published after
 * the close. Using the next open would flatter the result by a gap the reader never had
 * access to when deciding.
 *
 * `maxReturn` and `minReturn` are recorded alongside the point return because a win rate
 * on its own is the wrong measure for this product. A 25% hit rate whose winners run
 * 300% beats a 60% hit rate whose winners stop at 15%, and the point return at a fixed
 * horizon hides both the run and the drawdown that holding it would have required.
 */
export const RADAR_OUTCOME_METHOD_VERSION = 'radar-outcome-close-to-close-v1' as const

export const RADAR_HORIZONS = ['5D', '20D', '60D', '120D'] as const
export type RadarHorizon = typeof RADAR_HORIZONS[number]

export const HORIZON_SESSIONS: Readonly<Record<RadarHorizon, number>> = Object.freeze({
  '5D': 5, '20D': 20, '60D': 60, '120D': 120,
})

export interface SessionClose {
  readonly sessionDate: string
  readonly close: number
}

export interface ResolveOutcomeInput {
  readonly entrySessionDate: string
  readonly horizon: RadarHorizon
  /** Ascending, adjusted closes covering entry through at least the target session. */
  readonly closes: readonly SessionClose[]
  /** Ascending SPY closes over the same span; absent when SPY itself could not be read. */
  readonly benchmarkCloses?: readonly SessionClose[]
}

export type RadarOutcome =
  | {
    readonly status: 'RESOLVED'
    readonly targetSessionDate: string
    readonly entryPrice: number
    readonly exitPrice: number
    readonly returnPct: number
    readonly maxReturnPct: number
    readonly minReturnPct: number
    readonly spyReturnPct: number | null
  }
  | { readonly status: 'PENDING'; readonly sessionsAvailable: number; readonly sessionsRequired: number }
  | { readonly status: 'UNRESOLVABLE'; readonly reason: string }

export function resolveRadarOutcome(input: ResolveOutcomeInput): RadarOutcome {
  const required = HORIZON_SESSIONS[input.horizon]
  const entryIndex = input.closes.findIndex((bar) => bar.sessionDate === input.entrySessionDate)
  if (entryIndex < 0) {
    return {
      status: 'UNRESOLVABLE',
      reason: `行情里没有进榜日 ${input.entrySessionDate} 的日线`
        + (input.closes.length > 0
          ? `（区间 ${input.closes[0]?.sessionDate} 至 ${input.closes.at(-1)?.sessionDate}）`
          : '（区间为空）'),
    }
  }

  const forward = input.closes.slice(entryIndex)
  if (forward.some((bar) => !Number.isFinite(bar.close) || bar.close <= 0)) {
    return { status: 'UNRESOLVABLE', reason: '进榜日之后的日线含缺失或非正价格' }
  }
  // 交易日不足不是失败，是还没到期。写成 UNRESOLVABLE 会把「等着」记成「测不了」。
  if (forward.length <= required) {
    return { status: 'PENDING', sessionsAvailable: forward.length - 1, sessionsRequired: required }
  }

  const entryPrice = forward[0].close
  const target = forward[required]
  const path = forward.slice(1, required + 1).map((bar) => bar.close)
  const exitPrice = target.close

  return {
    status: 'RESOLVED',
    targetSessionDate: target.sessionDate,
    entryPrice,
    exitPrice,
    returnPct: (exitPrice / entryPrice - 1) * 100,
    maxReturnPct: (Math.max(...path) / entryPrice - 1) * 100,
    minReturnPct: (Math.min(...path) / entryPrice - 1) * 100,
    spyReturnPct: benchmarkReturn(input, target.sessionDate),
  }
}

/**
 * SPY over the same calendar span, or null when SPY's own bars are missing.
 *
 * Null rather than zero: a missing benchmark must not silently become "SPY was flat",
 * which would turn an unmeasured comparison into a favourable one.
 */
function benchmarkReturn(input: ResolveOutcomeInput, targetSessionDate: string): number | null {
  const bars = input.benchmarkCloses
  if (!bars || bars.length === 0) return null
  const start = bars.find((bar) => bar.sessionDate === input.entrySessionDate)
  const end = bars.find((bar) => bar.sessionDate === targetSessionDate)
  if (!start || !end || start.close <= 0) return null
  return (end.close / start.close - 1) * 100
}

/** Median, or null for an empty set. Used for the pool baseline the ranking must beat. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2
}
