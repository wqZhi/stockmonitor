import {
  listPendingCohorts, listPendingOutcomes, settleCandidateOutcome,
} from '../db/radar-ranking-repository.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { HORIZON_SESSIONS, median, resolveRadarOutcome, type SessionClose } from './outcomes.ts'

/**
 * Settles whichever pending outcomes have matured.
 *
 * Runs after the daily ranking so the two share one provider pass where possible. Bars
 * are fetched per symbol across the full span that any of its pending horizons needs,
 * rather than per (symbol, horizon), because the 120-day window subsumes the others.
 *
 * A symbol whose bars cannot be read leaves its rows PENDING rather than marking them
 * unresolvable: a provider outage today says nothing about whether the outcome is
 * measurable, and an UNRESOLVABLE row can never be revisited.
 *
 * Settlement is per (session, horizon) cohort, all-or-nothing. The pool median each
 * candidate is scored against is only knowable once every candidate from that session
 * has resolved, and a settled row is immutable — so the median is computed before the
 * first write. A cohort with one symbol still short of its horizon waits for the next run
 * rather than being measured against a partial pool whose median would drift.
 */
const DAY_MILLISECONDS = 86_400_000
const CALENDAR_DAYS_PER_SESSION = 1.6
const SPAN_MARGIN_DAYS = 25
const DELAYED_SIP_MARGIN_MILLISECONDS = (15 * 60 * 1_000) + 60_000
const BENCHMARK = 'SPY'

export type GetBars = (
  symbols: readonly string[],
  timeframe: '1Day',
  start: Date,
  end: Date,
) => Promise<ProviderResult<BarsBySymbol>>

export interface OutcomeRunnerOptions {
  readonly database: DatabaseSync
  readonly getBars: GetBars
  readonly now?: () => Date
  readonly easternDate?: (instant: Date) => string
}

export interface OutcomeRunSummary {
  readonly pending: number
  readonly resolved: number
  readonly unresolvable: number
  readonly stillPending: number
  readonly cohortsSettled: number
  readonly providerFailures: readonly string[]
}

export function createOutcomeRunner(options: OutcomeRunnerOptions) {
  const now = options.now ?? (() => new Date())
  const easternDate = options.easternDate
    ?? ((instant: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(instant))

  return {
    async run(): Promise<OutcomeRunSummary> {
      const instant = now()
      const settledAt = instant.toISOString()
      const end = new Date(instant.getTime() - DELAYED_SIP_MARGIN_MILLISECONDS)
      const cohorts = listPendingCohorts(options.database)
      if (cohorts.length === 0) {
        return { pending: 0, resolved: 0, unresolvable: 0, stillPending: 0, cohortsSettled: 0, providerFailures: [] }
      }
      const pending = cohorts.flatMap((cohort) => listPendingOutcomes(options.database, cohort))

      // 每个标的取一次：120 日窗口覆盖其余所有 horizon
      const spans = new Map<string, { earliest: string; sessions: number }>()
      for (const row of pending) {
        const current = spans.get(row.symbol)
        const sessions = HORIZON_SESSIONS[row.horizon]
        spans.set(row.symbol, {
          earliest: !current || row.sessionDate < current.earliest ? row.sessionDate : current.earliest,
          sessions: Math.max(current?.sessions ?? 0, sessions),
        })
      }

      const closes = new Map<string, readonly SessionClose[]>()
      const providerFailures: string[] = []
      const symbols = [...spans.keys()]
      const earliest = [...spans.values()].reduce(
        (oldest, span) => span.earliest < oldest ? span.earliest : oldest,
        [...spans.values()][0]?.earliest ?? easternDate(instant),
      )
      const start = new Date(Date.parse(`${earliest}T00:00:00Z`)
        - (120 * CALENDAR_DAYS_PER_SESSION + SPAN_MARGIN_DAYS) * DAY_MILLISECONDS)

      for (const batch of chunk([...symbols, BENCHMARK], 200)) {
        try {
          const result = await options.getBars(batch, '1Day', start, end)
          if (!result.data) {
            providerFailures.push(result.status.message ?? result.status.id)
            continue
          }
          for (const [symbol, bars] of Object.entries(result.data)) {
            closes.set(symbol, bars.map((bar) => ({
              sessionDate: easternDate(new Date(bar.timestamp)),
              close: bar.close,
            })))
          }
        } catch (error) {
          providerFailures.push(error instanceof Error ? error.message.slice(0, 200) : '未知错误')
        }
      }

      const benchmarkCloses = closes.get(BENCHMARK)
      let resolved = 0
      let unresolvable = 0
      let stillPending = 0
      let cohortsSettled = 0

      for (const cohort of cohorts) {
        const rows = listPendingOutcomes(options.database, cohort)
        const outcomes = rows.map((row) => {
          const symbolCloses = closes.get(row.symbol)
          // provider 没给到这只：算作未就绪。今天取不到数不代表结果不可测，
          // 而 UNRESOLVABLE 是一次性的，写下去就再也回不来。
          if (!symbolCloses) return { row, outcome: { status: 'PENDING' as const, sessionsAvailable: 0, sessionsRequired: HORIZON_SESSIONS[row.horizon] } }
          return {
            row,
            outcome: resolveRadarOutcome({
              entrySessionDate: row.sessionDate,
              horizon: row.horizon,
              closes: symbolCloses,
              ...(benchmarkCloses ? { benchmarkCloses } : {}),
            }),
          }
        })

        // 整批要么一起结算，要么一起等：部分池子的中位数会随后续结算漂移
        if (outcomes.some(({ outcome }) => outcome.status === 'PENDING')) {
          stillPending += rows.length
          continue
        }

        const poolReturns = outcomes
          .filter(({ outcome }) => outcome.status === 'RESOLVED')
          .map(({ outcome }) => (outcome as { returnPct: number }).returnPct)
        const poolMedian = median(poolReturns)

        for (const { row, outcome } of outcomes) {
          if (outcome.status === 'UNRESOLVABLE') {
            settleCandidateOutcome(options.database, { ...row, settledAt, unresolvableReason: outcome.reason })
            unresolvable += 1
            continue
          }
          if (outcome.status !== 'RESOLVED' || poolMedian === null) continue
          settleCandidateOutcome(options.database, {
            ...row,
            settledAt,
            resolved: {
              targetSessionDate: outcome.targetSessionDate,
              entryPrice: outcome.entryPrice,
              exitPrice: outcome.exitPrice,
              returnPct: outcome.returnPct,
              maxReturnPct: outcome.maxReturnPct,
              minReturnPct: outcome.minReturnPct,
              spyReturnPct: outcome.spyReturnPct,
              poolMedianReturnPct: poolMedian,
            },
          })
          resolved += 1
        }
        cohortsSettled += 1
      }

      return { pending: pending.length, resolved, unresolvable, stillPending, cohortsSettled, providerFailures }
    },
  }
}

function chunk<T>(items: readonly T[], size: number): readonly T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}
