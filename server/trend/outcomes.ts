import type { MarketBar } from '../providers/types.ts'
import { getNyseTradingDay } from '../market/nyse-calendar.ts'

export type TrendForwardHorizon = '5D' | '20D' | '60D'

export type TrendForwardOutcome = Readonly<{
  horizon: TrendForwardHorizon
  status: 'PENDING' | 'RESOLVED'
  targetSessionDate: string | null
  stockReturnPct: number | null
  spyReturnPct: number | null
  excessReturnPct: number | null
}>

export interface ResolveTrendOutcomesInput {
  /** Session whose closing price opened the episode. */
  readonly openedSessionDate: string
  readonly stockBars: readonly MarketBar[]
  readonly spyBars: readonly MarketBar[]
  /** Inclusive session-date cutoff; later bars cannot affect the result. */
  readonly asOfDate: string
}

const HORIZONS: readonly Readonly<{ horizon: TrendForwardHorizon; sessions: number }>[] = Object.freeze([
  Object.freeze({ horizon: '5D', sessions: 5 }),
  Object.freeze({ horizon: '20D', sessions: 20 }),
  Object.freeze({ horizon: '60D', sessions: 60 }),
])

export function resolveTrendOutcomes(input: ResolveTrendOutcomesInput): readonly TrendForwardOutcome[] {
  validateDate(input.openedSessionDate, 'openedSessionDate')
  validateDate(input.asOfDate, 'asOfDate')
  if (input.openedSessionDate > input.asOfDate) throw new Error('openedSessionDate must not be after asOfDate')

  const stockByDate = completedCloses(input.stockBars, input.asOfDate, 'stockBars')
  const spyByDate = completedCloses(input.spyBars, input.asOfDate, 'spyBars')
  const openingStockClose = stockByDate.get(input.openedSessionDate)
  const openingSpyClose = spyByDate.get(input.openedSessionDate)
  const laterSpySessions = [...spyByDate.keys()]
    .filter((date) => date > input.openedSessionDate)
    .sort((left, right) => left.localeCompare(right))

  const outcomes = HORIZONS.map(({ horizon, sessions }) => {
    const targetSessionDate = laterSpySessions[sessions - 1] ?? null
    if (!targetSessionDate || openingStockClose === undefined || openingSpyClose === undefined) {
      return pending(horizon, targetSessionDate)
    }
    const targetStockClose = stockByDate.get(targetSessionDate)
    const targetSpyClose = spyByDate.get(targetSessionDate)
    if (targetStockClose === undefined || targetSpyClose === undefined) return pending(horizon, targetSessionDate)

    const stockReturnPct = returnPct(openingStockClose, targetStockClose)
    const spyReturnPct = returnPct(openingSpyClose, targetSpyClose)
    return Object.freeze({
      horizon,
      status: 'RESOLVED' as const,
      targetSessionDate,
      stockReturnPct,
      spyReturnPct,
      excessReturnPct: round(stockReturnPct - spyReturnPct),
    })
  })
  return Object.freeze(outcomes)
}

function completedCloses(
  bars: readonly MarketBar[],
  asOfDate: string,
  field: 'stockBars' | 'spyBars',
): ReadonlyMap<string, number> {
  const closes = new Map<string, number>()
  for (const bar of bars) {
    const date = sessionDate(bar.timestamp, field)
    if (date > asOfDate) continue
    if (!isObservedTradingSession(date)) continue
    if (!Number.isFinite(bar.close) || bar.close <= 0) {
      throw new Error(`${field} must contain a positive finite close`)
    }
    const existing = closes.get(date)
    if (existing !== undefined && existing !== bar.close) {
      throw new Error(`${field} contains conflicting closes for ${date}`)
    }
    closes.set(date, bar.close)
  }
  return closes
}

function isObservedTradingSession(date: string): boolean {
  const calendar = getNyseTradingDay(date)
  if (calendar.status !== 'UNKNOWN') return calendar.status === 'OPEN'
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay()
  // Historical validation predates the bounded live calendar; an actual weekday SPY bar is the session record.
  return weekday !== 0 && weekday !== 6
}

function sessionDate(timestamp: string, field: string): string {
  const date = timestamp.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}T/.test(timestamp) || !isCalendarDate(date)) {
    throw new Error(`${field} contains an invalid timestamp`)
  }
  return date
}

function validateDate(value: string, field: string): void {
  if (!isCalendarDate(value)) throw new Error(`${field} must be YYYY-MM-DD`)
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function returnPct(base: number, target: number): number {
  return round(((target / base) - 1) * 100)
}

function round(value: number): number {
  return Number(value.toFixed(12))
}

function pending(horizon: TrendForwardHorizon, targetSessionDate: string | null): TrendForwardOutcome {
  return Object.freeze({
    horizon,
    status: 'PENDING',
    targetSessionDate,
    stockReturnPct: null,
    spyReturnPct: null,
    excessReturnPct: null,
  })
}
