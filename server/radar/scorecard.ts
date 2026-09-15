import { HORIZON_SESSIONS, median, RADAR_HORIZONS, type RadarHorizon } from './outcomes.ts'

/**
 * Turns settled outcomes into the two scorecards, and refuses to overstate either.
 *
 * Rows are not samples. Two hundred candidates settled from the same session move with
 * the same market and count as roughly one observation, so the sample unit reported here
 * is the non-overlapping period — 40 daily sessions at a 20-day horizon is about two
 * independent looks, not forty. Every headline number carries that count beside it.
 *
 * The primary baseline is the pool median, not SPY. CLAUDE.md is explicit that on
 * high-beta names a "vs SPY" figure mostly reports beta; what the ranking claims is that
 * its top slice beats the pool it ranked, and that is the only comparison which isolates
 * the ordering from the gating.
 *
 * A win rate alone would mislead for this product. A quarter of candidates running 300%
 * beats two thirds of them stopping at 15%, and the point return at a fixed horizon hides
 * both the run that was available and the drawdown that holding it would have demanded —
 * so the distribution travels with the rate, never without it.
 */

/** Below this many non-overlapping periods, no claim about edge is made. A stated judgment. */
export const MINIMUM_INDEPENDENT_PERIODS = 20
/** Candidates whose horizon return cleared this are counted as right-tail outcomes. */
export const RIGHT_TAIL_THRESHOLD_PCT = 50

export interface SettledOutcomeRow {
  readonly sessionDate: string
  readonly symbol: string
  readonly horizon: RadarHorizon
  readonly rank: number
  readonly returnPct: number
  readonly spyReturnPct: number | null
  readonly poolMedianReturnPct: number | null
  readonly maxReturnPct: number
  readonly minReturnPct: number
}

export interface CohortStats {
  readonly count: number
  readonly medianReturnPct: number | null
  /** Median of (return − pool median). The ordering's own contribution. */
  readonly medianExcessVsPoolPct: number | null
  /** Share beating the pool median. Reported only alongside the distribution below. */
  readonly hitRateVsPool: number | null
  readonly rightTailCount: number
  readonly worstReturnPct: number | null
  /** Median of the highest point reached — what was available to whoever held on. */
  readonly medianMaxReturnPct: number | null
  /** Median of the lowest point reached — what holding on would have required. */
  readonly medianMinReturnPct: number | null
}

export interface HorizonScorecard {
  readonly horizon: RadarHorizon
  readonly settledRows: number
  readonly settledSessions: number
  /** settledSessions / horizon sessions, floored. The honest sample unit. */
  readonly independentPeriods: number
  readonly sufficient: boolean
  /** The displayed slice: does the ordering add anything over the pool it ordered? */
  readonly displayed: CohortStats
  /** The whole scored pool: do the gates add anything over the index? */
  readonly pool: CohortStats
  readonly poolMedianVsSpyPct: number | null
}

export interface DiscoveryScorecard {
  readonly ruleVersion: string
  readonly displayedRankLimit: number
  readonly horizons: readonly HorizonScorecard[]
  readonly pendingRows: number
  readonly unresolvableRows: number
}

export interface BuildDiscoveryScorecardInput {
  readonly ruleVersion: string
  readonly rows: readonly SettledOutcomeRow[]
  readonly pendingRows: number
  readonly unresolvableRows: number
  readonly displayedRankLimit?: number
}

export function buildDiscoveryScorecard(input: BuildDiscoveryScorecardInput): DiscoveryScorecard {
  const displayedRankLimit = input.displayedRankLimit ?? 25
  return {
    ruleVersion: input.ruleVersion,
    displayedRankLimit,
    pendingRows: input.pendingRows,
    unresolvableRows: input.unresolvableRows,
    horizons: RADAR_HORIZONS.map((horizon) => {
      const rows = input.rows.filter((row) => row.horizon === horizon)
      const sessions = new Set(rows.map((row) => row.sessionDate)).size
      const independentPeriods = Math.floor(sessions / HORIZON_SESSIONS[horizon])
      const displayed = rows.filter((row) => row.rank <= displayedRankLimit)
      const spyReturns = rows.map((row) => row.spyReturnPct).filter((value): value is number => value !== null)
      const poolMedian = median(rows.map((row) => row.returnPct))
      const spyMedian = median(spyReturns)
      return {
        horizon,
        settledRows: rows.length,
        settledSessions: sessions,
        independentPeriods,
        sufficient: independentPeriods >= MINIMUM_INDEPENDENT_PERIODS,
        displayed: summarize(displayed),
        pool: summarize(rows),
        poolMedianVsSpyPct: poolMedian === null || spyMedian === null ? null : poolMedian - spyMedian,
      }
    }),
  }
}

function summarize(rows: readonly SettledOutcomeRow[]): CohortStats {
  if (rows.length === 0) {
    return {
      count: 0, medianReturnPct: null, medianExcessVsPoolPct: null, hitRateVsPool: null,
      rightTailCount: 0, worstReturnPct: null, medianMaxReturnPct: null, medianMinReturnPct: null,
    }
  }
  const excesses = rows
    .map((row) => row.poolMedianReturnPct === null ? null : row.returnPct - row.poolMedianReturnPct)
    .filter((value): value is number => value !== null)
  return {
    count: rows.length,
    medianReturnPct: median(rows.map((row) => row.returnPct)),
    medianExcessVsPoolPct: median(excesses),
    // 与池内中位数比较需要池内中位数存在；缺了就是 null，不退化成「跑赢 SPY」
    hitRateVsPool: excesses.length === 0
      ? null
      : excesses.filter((value) => value > 0).length / excesses.length,
    rightTailCount: rows.filter((row) => row.returnPct >= RIGHT_TAIL_THRESHOLD_PCT).length,
    worstReturnPct: Math.min(...rows.map((row) => row.returnPct)),
    medianMaxReturnPct: median(rows.map((row) => row.maxReturnPct)),
    medianMinReturnPct: median(rows.map((row) => row.minReturnPct)),
  }
}

// ---- 用户自己的成绩单 ----

export interface CommitmentResultRow {
  readonly commitmentId: string
  readonly ticker: string
  readonly entrySessionDate: string
  readonly entryPrice: number
  readonly status: 'OPEN' | 'CLOSED'
  /** Exit close for a closed commitment, latest close for an open one; null when unknown. */
  readonly currentPrice: number | null
  /**
   * Equal-weight return of the whole displayed list from the same session over the same
   * span. This is the baseline that isolates the user's picking from the list's own moves.
   */
  readonly listReturnPct: number | null
}

export interface CaptureScorecard {
  readonly closed: number
  readonly open: number
  readonly priced: number
  readonly unpriced: number
  readonly medianReturnPct: number | null
  readonly hitRateVsList: number | null
  readonly medianExcessVsListPct: number | null
  readonly bestReturnPct: number | null
  readonly worstReturnPct: number | null
  readonly sufficient: boolean
}

export function buildCaptureScorecard(rows: readonly CommitmentResultRow[]): CaptureScorecard {
  const priced = rows.filter((row) => row.currentPrice !== null && row.entryPrice > 0)
  const returns = priced.map((row) => ((row.currentPrice as number) / row.entryPrice - 1) * 100)
  const excesses = priced
    .map((row, index) => row.listReturnPct === null ? null : returns[index] - row.listReturnPct)
    .filter((value): value is number => value !== null)
  return {
    closed: rows.filter((row) => row.status === 'CLOSED').length,
    open: rows.filter((row) => row.status === 'OPEN').length,
    priced: priced.length,
    unpriced: rows.length - priced.length,
    medianReturnPct: median(returns),
    hitRateVsList: excesses.length === 0
      ? null
      : excesses.filter((value) => value > 0).length / excesses.length,
    medianExcessVsListPct: median(excesses),
    bestReturnPct: returns.length === 0 ? null : Math.max(...returns),
    worstReturnPct: returns.length === 0 ? null : Math.min(...returns),
    // 你自己的样本单位是「笔」，且每笔含你的挑选与纪律；20 笔以下不区分优势与运气
    sufficient: priced.length >= MINIMUM_INDEPENDENT_PERIODS,
  }
}
