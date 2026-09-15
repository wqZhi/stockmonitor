import type { RadarCommitment } from '../db/radar-commitment-repository.ts'
import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { evaluateExitRule, type ExitRule } from './exit-rules.ts'

/**
 * Daily evaluation of pre-committed exit rules.
 *
 * This is the only writer of `EXIT_RULE_TRIGGERED`: that event asserts a stored rule was
 * checked against real prices, so nothing that has not performed the check may record
 * one — the HTTP layer refuses it outright.
 *
 * A check that cannot be performed is written down as such. Skipping it would leave the
 * card indistinguishable from a rule that held, which turns a data outage into a silent
 * loss of the only protection the ledger provides.
 *
 * Bars are requested per commitment rather than per symbol batch: a `BELOW_SMA` rule
 * needs history reaching back before its own entry date, and two commitments on the same
 * ticker can need different windows.
 */
const DAY_MILLISECONDS = 86_400_000
/** Trading sessions are roughly 70% of calendar days; the margin covers holiday clusters. */
const CALENDAR_DAYS_PER_SESSION = 1.6
const HISTORY_MARGIN_DAYS = 20
/** The free SIP tier refuses the most recent 15 minutes, so never ask for them. */
const DELAYED_SIP_MARGIN_MILLISECONDS = (15 * 60 * 1_000) + 60_000

export interface ExitCheckStore {
  readonly listOpen: (asOf: string) => readonly RadarCommitment[] | Promise<readonly RadarCommitment[]>
  readonly recordCheck: (input: Readonly<{
    commitmentId: string
    sessionDate: string
    status: 'TRIGGERED' | 'NOT_TRIGGERED' | 'INSUFFICIENT_DATA'
    reason: string
    ruleKind: ExitRule['kind']
    evaluatedAt: string
    closePrice?: number
  }>) => void | Promise<void>
  readonly appendTriggered: (input: Readonly<{
    commitmentId: string
    sessionDate: string
    price: number
    reason: string
    occurredAt: string
  }>) => void | Promise<void>
}

export type GetBars = (
  symbols: readonly string[],
  timeframe: '1Day',
  start: Date,
  end: Date,
) => Promise<ProviderResult<BarsBySymbol>>

export interface ExitCheckerOptions {
  readonly store: ExitCheckStore
  readonly getBars: GetBars
  readonly now?: () => Date
}

export interface ExitCheckSummary {
  readonly sessionDate: string
  readonly checked: number
  readonly triggered: number
  readonly notTriggered: number
  readonly insufficient: number
  /** Commitments whose rule fired on this run and had no prior trigger event. */
  readonly newlyTriggered: readonly string[]
}

export function createExitChecker(options: ExitCheckerOptions) {
  const now = options.now ?? (() => new Date())

  return {
    async run(): Promise<ExitCheckSummary> {
      const instant = now()
      const sessionDate = easternDate(instant)
      const evaluatedAt = instant.toISOString()
      const commitments = await options.store.listOpen(sessionDate)

      let triggered = 0
      let notTriggered = 0
      let insufficient = 0
      const newlyTriggered: string[] = []

      for (const commitment of commitments) {
        const result = await evaluateOne(commitment, instant, options.getBars)

        await options.store.recordCheck({
          commitmentId: commitment.id,
          sessionDate,
          status: result.status,
          reason: result.reason,
          ruleKind: commitment.exitRule.kind,
          evaluatedAt,
          // 检查跑不成时不写价格：记一个过期价会让无人看管的仓位看起来被量过
          ...(result.status === 'INSUFFICIENT_DATA' ? {} : { closePrice: result.closePrice }),
        })

        if (result.status === 'TRIGGERED') {
          triggered += 1
          // 已经记过一次触发就不重复记；承诺仍是 OPEN，平仓与否是用户的决定
          const already = commitment.events.some((event) => event.kind === 'EXIT_RULE_TRIGGERED')
          if (!already) {
            await options.store.appendTriggered({
              commitmentId: commitment.id,
              sessionDate: result.sessionDate,
              price: result.price,
              reason: result.reason,
              occurredAt: evaluatedAt,
            })
            newlyTriggered.push(commitment.id)
          }
        } else if (result.status === 'NOT_TRIGGERED') {
          notTriggered += 1
        } else {
          insufficient += 1
        }
      }

      return {
        sessionDate,
        checked: commitments.length,
        triggered,
        notTriggered,
        insufficient,
        newlyTriggered,
      }
    },
  }
}

type OneResult =
  | {
    readonly status: 'TRIGGERED'; readonly reason: string
    readonly sessionDate: string; readonly price: number; readonly closePrice: number
  }
  | { readonly status: 'NOT_TRIGGERED'; readonly reason: string; readonly closePrice: number }
  | { readonly status: 'INSUFFICIENT_DATA'; readonly reason: string }

async function evaluateOne(
  commitment: RadarCommitment,
  instant: Date,
  getBars: GetBars,
): Promise<OneResult> {
  const lookbackSessions = commitment.exitRule.kind === 'BELOW_SMA' ? commitment.exitRule.sessions : 1
  const start = new Date(
    Date.parse(`${commitment.entrySessionDate}T00:00:00Z`)
    - ((lookbackSessions * CALENDAR_DAYS_PER_SESSION) + HISTORY_MARGIN_DAYS) * DAY_MILLISECONDS,
  )
  const end = new Date(instant.getTime() - DELAYED_SIP_MARGIN_MILLISECONDS)

  let bars: BarsBySymbol | undefined
  try {
    const result = await getBars([commitment.ticker], '1Day', start, end)
    bars = result.data
    if (!bars) {
      return { status: 'INSUFFICIENT_DATA', reason: `行情不可用：${result.status.message ?? result.status.id}` }
    }
  } catch (error) {
    return {
      status: 'INSUFFICIENT_DATA',
      reason: `行情请求失败：${error instanceof Error ? error.message.slice(0, 200) : '未知错误'}`,
    }
  }

  const rows = bars[commitment.ticker] ?? []
  if (rows.length === 0) {
    return { status: 'INSUFFICIENT_DATA', reason: `${commitment.ticker} 在请求区间内没有日线` }
  }

  const sessions = rows.map((bar) => easternDate(new Date(bar.timestamp)))
  const closes = rows.map((bar) => bar.close)
  const entryIndex = sessions.indexOf(commitment.entrySessionDate)
  if (entryIndex < 0) {
    return {
      status: 'INSUFFICIENT_DATA',
      reason: `行情里没有进场日 ${commitment.entrySessionDate} 的日线（区间 ${sessions[0]} 至 ${sessions[sessions.length - 1]}）`,
    }
  }

  const evaluation = evaluateExitRule({
    rule: commitment.exitRule,
    entryPrice: commitment.entryPrice,
    closes,
    entryIndex,
  })
  const latestClose = closes[closes.length - 1] as number
  if (evaluation.status === 'TRIGGERED') {
    return {
      status: 'TRIGGERED',
      reason: evaluation.reason,
      sessionDate: sessions[evaluation.sessionIndex] ?? commitment.entrySessionDate,
      price: closes[evaluation.sessionIndex] ?? commitment.entryPrice,
      closePrice: latestClose,
    }
  }
  if (evaluation.status === 'NOT_TRIGGERED') {
    return { status: 'NOT_TRIGGERED', reason: evaluation.reason, closePrice: latestClose }
  }
  return { status: evaluation.status, reason: evaluation.reason }
}

function easternDate(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(instant)
}
