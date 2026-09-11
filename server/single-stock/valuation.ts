import type { MarketBar } from '../providers/types.ts'
import type { CompanyFacts, XbrlEntry } from './financial-safety.ts'
import { asOfCompanyFacts } from './point-in-time.ts'

/**
 * Where today's earnings multiple sits within the company's own history.
 *
 * An absolute P/E says little on its own — 15x is cheap for software and dear for an
 * airline. A percentile against the same company's own past asks something answerable:
 * is the market paying more or less for these earnings than it usually does?
 *
 * Built point-in-time. Each historical multiple uses only the EPS that had actually been
 * filed on that date, so the series is what an observer could have computed then rather
 * than what hindsight makes available. Without that, a percentile drifts quietly in the
 * direction of every subsequent restatement.
 *
 * **Measurement only.** This is displayed and never gates anything: the drawdown grid
 * and its two checks are untouched. Valuation joins the decision only once the replay
 * harness shows it adds something, and that evidence does not exist yet.
 */

export const VALUATION_METHOD_VERSION = 'trailing-eps-percentile-v1'

export interface ValuationPoint {
  readonly date: string
  readonly price: number
  readonly eps: number
  readonly pe: number
}

export interface ValuationPercentile {
  readonly symbol: string
  readonly status: 'AVAILABLE' | 'INSUFFICIENT_DATA' | 'NOT_MEANINGFUL'
  readonly reason: string
  readonly currentPe?: number
  readonly percentile?: number
  readonly medianPe?: number
  readonly minPe?: number
  readonly maxPe?: number
  readonly samples?: number
  readonly history?: readonly ValuationPoint[]
}

const EPS_TAGS = [
  'EarningsPerShareDiluted',
  'EarningsPerShareBasicAndDiluted',
  'EarningsPerShareBasic',
] as const

const MIN_ANNUAL_DAYS = 340
const MAX_ANNUAL_DAYS = 400
const DAY_MS = 24 * 60 * 60 * 1_000
const MIN_SAMPLES = 60
/** Sample the history monthly: daily points add no information and multiply the work. */
const SAMPLE_STRIDE_SESSIONS = 21

function annualEps(facts: CompanyFacts): number | undefined {
  for (const taxonomy of Object.values(facts.facts ?? {})) {
    for (const tag of EPS_TAGS) {
      const entries = (taxonomy[tag]?.units?.['USD/shares'] ?? []) as readonly XbrlEntry[]
      const annual = entries.filter((entry) => {
        if (typeof entry.val !== 'number' || !Number.isFinite(entry.val)) return false
        if (typeof entry.start !== 'string' || typeof entry.end !== 'string') return false
        const days = (Date.parse(entry.end) - Date.parse(entry.start)) / DAY_MS
        return days >= MIN_ANNUAL_DAYS && days <= MAX_ANNUAL_DAYS
      })
      const latest = [...annual].sort((a, b) => Date.parse(a.end as string) - Date.parse(b.end as string)).at(-1)
      if (latest) return latest.val as number
    }
  }
  return undefined
}

export function buildValuationPercentile(
  symbol: string,
  bars: readonly MarketBar[],
  facts: CompanyFacts,
): ValuationPercentile {
  const history: ValuationPoint[] = []
  for (let index = bars.length - 1; index >= 0; index -= SAMPLE_STRIDE_SESSIONS) {
    const bar = bars[index]
    const date = bar.timestamp.slice(0, 10)
    const eps = annualEps(asOfCompanyFacts(facts, date))
    // A loss-making year has no meaningful multiple; skipping beats plotting a negative
    // or a near-infinite P/E that would distort every percentile around it.
    if (eps === undefined || eps <= 0 || !(bar.close > 0)) continue
    history.push(Object.freeze({ date, price: bar.close, eps, pe: round(bar.close / eps) }))
  }
  history.reverse()

  if (history.length < MIN_SAMPLES) {
    return {
      symbol, status: 'INSUFFICIENT_DATA', samples: history.length,
      reason: `可用估值样本 ${history.length} 个，少于 ${MIN_SAMPLES} 个，分位没有意义`,
    }
  }

  const current = history.at(-1) as ValuationPoint
  const sorted = [...history].map((point) => point.pe).sort((a, b) => a - b)
  const below = sorted.filter((pe) => pe < current.pe).length
  return {
    symbol, status: 'AVAILABLE',
    reason: `当前 PE ${current.pe}，处于自身历史 ${Math.round((below / sorted.length) * 100)}% 分位`,
    currentPe: current.pe,
    percentile: Math.round((below / sorted.length) * 100),
    medianPe: sorted[Math.floor(sorted.length / 2)],
    minPe: sorted[0],
    maxPe: sorted.at(-1),
    samples: history.length,
    history: Object.freeze(history),
  }
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}
