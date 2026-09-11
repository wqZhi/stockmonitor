import { getNyseSessionWindow, isNyseTradingDay } from '../market/nyse-calendar.ts'
import type { MarketBar } from '../providers/types.ts'

export type ForwardHorizon = 5 | 20

export interface ResolvedForwardOutcome {
  readonly horizon: ForwardHorizon
  readonly targetSessionDate: string
  readonly resolvedAt: string
  readonly stockClose: number
  readonly spyClose: number
  readonly stockReturnPct: number
  readonly spyReturnPct: number
  readonly excessReturnPct: number
}

export interface ResolveForwardOutcomesInput {
  readonly observedSessionDate: string
  readonly observedStockClose: number
  readonly observedSpyClose: number
  readonly stockBars: readonly MarketBar[]
  readonly spyBars: readonly MarketBar[]
  readonly now: Date
}

const HORIZONS = Object.freeze([5, 20] as const)

export function resolveForwardOutcomes(input: ResolveForwardOutcomesInput): readonly ResolvedForwardOutcome[] {
  if (!isPositiveFinite(input.observedStockClose) || !isPositiveFinite(input.observedSpyClose)) return Object.freeze([])
  const sessions = nextNyseSessions(input.observedSessionDate, 20)
  if (sessions.length < 20) return Object.freeze([])
  const stockByDate = completedBarsByDate(input.stockBars, input.now)
  const spyByDate = completedBarsByDate(input.spyBars, input.now)

  const results = HORIZONS.flatMap((horizon) => {
    const requiredSessions = sessions.slice(0, horizon)
    if (!requiredSessions.every((date) => stockByDate.has(date) && spyByDate.has(date))) return []
    const targetSessionDate = requiredSessions.at(-1) as string
    const stock = stockByDate.get(targetSessionDate) as MarketBar
    const spy = spyByDate.get(targetSessionDate) as MarketBar
    return [Object.freeze({
      horizon,
      targetSessionDate,
      resolvedAt: input.now.toISOString(),
      stockClose: round(stock.close, 4),
      spyClose: round(spy.close, 4),
      stockReturnPct: percentChange(stock.close, input.observedStockClose),
      spyReturnPct: percentChange(spy.close, input.observedSpyClose),
      excessReturnPct: round(
        percentChange(stock.close, input.observedStockClose) - percentChange(spy.close, input.observedSpyClose),
        2,
      ),
    })]
  })
  return Object.freeze(results)
}

function nextNyseSessions(date: string, count: number): readonly string[] {
  const cursor = new Date(`${date}T12:00:00.000Z`)
  if (Number.isNaN(cursor.getTime()) || !isNyseTradingDay(date)) return Object.freeze([])
  const sessions: string[] = []
  for (let days = 0; days < 60 && sessions.length < count; days += 1) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    const candidate = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(candidate)) sessions.push(candidate)
  }
  return Object.freeze(sessions)
}

function completedBarsByDate(bars: readonly MarketBar[], now: Date): ReadonlyMap<string, MarketBar> {
  const entries = bars.flatMap((bar) => {
    if (!isValidBar(bar)) return []
    const date = toNewYorkDate(bar.timestamp)
    const session = getNyseSessionWindow(date)
    if (!session || Date.parse(session.closeAt) > now.getTime()) return []
    return [[date, bar] as const]
  }).sort(([left], [right]) => left.localeCompare(right))
  return new Map(entries)
}

const newYorkDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})

function toNewYorkDate(timestamp: string): string {
  const parts = newYorkDateFormatter.formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function isValidBar(bar: MarketBar): boolean {
  return isPositiveFinite(bar.close) && Number.isFinite(bar.volume) && bar.volume > 0
    && !Number.isNaN(Date.parse(bar.timestamp))
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function percentChange(current: number, previous: number): number {
  return round(((current / previous) - 1) * 100, 2)
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round((value + Number.EPSILON) * scale) / scale
}
