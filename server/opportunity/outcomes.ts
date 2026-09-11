import { getNyseSessionWindow, getNyseTradingDay } from '../market/nyse-calendar.ts'
import type { MarketBar } from '../providers/types.ts'
import type { OpportunityOutcomeHorizon } from '../db/opportunity-repository.ts'

export interface OpportunityOutcomeResolutionInput {
  readonly horizon: OpportunityOutcomeHorizon
  readonly eventAt: string
  readonly referencePrice: number | null
  readonly referenceSpyPrice: number | null
  readonly candidateBars: readonly MarketBar[]
  readonly spyBars: readonly MarketBar[]
  readonly now: Date
}

export interface OpportunityOutcomeResolution {
  readonly horizon: OpportunityOutcomeHorizon
  readonly targetDataAt: string
  readonly resolvedAt: string
  readonly returnPct: number
  readonly spyAdjustedReturnPct: number
}

interface OutcomeBar {
  readonly timestamp: string
  readonly timestampMs: number
  readonly close: number
  readonly date: string
}

interface BarPair {
  readonly candidate: OutcomeBar
  readonly spy: OutcomeBar
  readonly targetDataAt: string
}

const newYorkDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})
const FIVE_MINUTES_MS = 5 * 60 * 1_000

export function resolveOpportunityOutcome(input: OpportunityOutcomeResolutionInput): OpportunityOutcomeResolution | null {
  const eventMs = Date.parse(input.eventAt)
  const nowMs = input.now instanceof Date ? input.now.getTime() : Number.NaN
  if (!Number.isFinite(eventMs) || !Number.isFinite(nowMs) || eventMs > nowMs) return null
  if (!isPositive(input.referencePrice) || !isPositive(input.referenceSpyPrice)) return null
  const candidate = regularBars(input.candidateBars, nowMs)
  const spy = regularBars(input.spyBars, nowMs)
  const pair = input.horizon === '1H'
    ? pairAtOrAfter(candidate, spy, eventMs + 60 * 60 * 1_000)
    : pairAtSessionClose(candidate, spy, targetSessionDate(input.horizon, eventMs), nowMs)
  if (!pair) return null
  const returnPct = percentChange(pair.candidate.close, input.referencePrice)
  const spyReturnPct = percentChange(pair.spy.close, input.referenceSpyPrice)
  return Object.freeze({
    horizon: input.horizon,
    targetDataAt: pair.targetDataAt,
    resolvedAt: input.now.toISOString(),
    returnPct,
    spyAdjustedReturnPct: round(returnPct - spyReturnPct, 2),
  })
}

function regularBars(bars: readonly MarketBar[], nowMs: number): readonly OutcomeBar[] {
  return Object.freeze(bars.flatMap((bar) => {
    if (!Number.isFinite(bar.close) || bar.close <= 0) return []
    const timestampMs = Date.parse(bar.timestamp)
    if (!Number.isFinite(timestampMs) || timestampMs + FIVE_MINUTES_MS > nowMs) return []
    const timestamp = new Date(timestampMs).toISOString()
    const date = toNewYorkDate(timestamp)
    const window = getNyseSessionWindow(date)
    if (!window || timestampMs < Date.parse(window.openAt) || timestampMs + FIVE_MINUTES_MS > Date.parse(window.closeAt)) return []
    return [{ timestamp, timestampMs, close: bar.close, date }]
  }).sort((left, right) => left.timestampMs - right.timestampMs))
}

function pairAtOrAfter(candidate: readonly OutcomeBar[], spy: readonly OutcomeBar[], targetMs: number): BarPair | null {
  for (const candidateBar of candidate) {
    if (candidateBar.timestampMs < targetMs) continue
    const spyBar = spy.find((value) => value.timestampMs >= candidateBar.timestampMs)
    if (!spyBar) continue
    const commonAt = Math.max(candidateBar.timestampMs, spyBar.timestampMs)
    const alignedCandidate = latestAtOrBefore(candidate, commonAt)
    const alignedSpy = latestAtOrBefore(spy, commonAt)
    if (alignedCandidate && alignedSpy) return Object.freeze({
      candidate: alignedCandidate,
      spy: alignedSpy,
      targetDataAt: new Date(commonAt).toISOString(),
    })
  }
  return null
}

function pairAtSessionClose(
  candidate: readonly OutcomeBar[],
  spy: readonly OutcomeBar[],
  date: string | null,
  nowMs: number,
): BarPair | null {
  if (!date) return null
  const window = getNyseSessionWindow(date)
  if (!window || nowMs < Date.parse(window.closeAt)) return null
  const candidateDay = candidate.filter((bar) => bar.date === date)
  const spyDay = spy.filter((bar) => bar.date === date)
  const candidateLast = candidateDay.at(-1)
  const spyLast = spyDay.at(-1)
  if (!candidateLast || !spyLast) return null
  const commonAt = Math.min(candidateLast.timestampMs, spyLast.timestampMs)
  const alignedCandidate = latestAtOrBefore(candidateDay, commonAt)
  const alignedSpy = latestAtOrBefore(spyDay, commonAt)
  if (!alignedCandidate || !alignedSpy) return null
  return Object.freeze({
    candidate: alignedCandidate,
    spy: alignedSpy,
    targetDataAt: new Date(commonAt).toISOString(),
  })
}

function targetSessionDate(horizon: OpportunityOutcomeHorizon, eventMs: number): string | null {
  const eventDate = toNewYorkDate(new Date(eventMs).toISOString())
  const offset = horizon === 'CLOSE' ? 1 : horizon === '1D' ? 1 : 5
  if (horizon === 'CLOSE' && getNyseTradingDay(eventDate).status === 'OPEN') {
    const window = getNyseSessionWindow(eventDate)
    if (window && eventMs < Date.parse(window.closeAt)) return eventDate
  }
  let cursor = new Date(`${eventDate}T12:00:00.000Z`)
  let remaining = offset
  for (let index = 0; index < 40; index += 1) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    const date = cursor.toISOString().slice(0, 10)
    if (getNyseTradingDay(date).status !== 'OPEN') continue
    remaining -= 1
    if (remaining === 0) return date
  }
  return null
}

function latestAtOrBefore(bars: readonly OutcomeBar[], timestampMs: number): OutcomeBar | undefined {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]
    if (bar && bar.timestampMs <= timestampMs) return bar
  }
  return undefined
}

function toNewYorkDate(timestamp: string): string {
  const parts = newYorkDateFormatter.formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function isPositive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0
}

function percentChange(current: number, previous: number): number {
  return round(((current / previous) - 1) * 100, 2)
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round((value + Number.EPSILON) * scale) / scale
}
