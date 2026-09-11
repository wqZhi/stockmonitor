import type { MarketBar } from '../providers/types.ts'
import { getNyseSessionWindow, getNyseTradingDay } from './nyse-calendar.ts'

export type Freshness = 'fresh' | 'stale' | 'unavailable'

export function round(value: number, digits = 2): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function percentReturn(prices: readonly number[], periods: number): number | undefined {
  if (prices.length <= periods || periods < 1) return undefined
  const current = prices.at(-1)
  const previous = prices.at(-(periods + 1))
  if (current === undefined || previous === undefined || previous === 0) return undefined
  return round(((current / previous) - 1) * 100)
}

export function calculateRsi(prices: readonly number[], period: number): number | undefined {
  if (prices.length <= period || period < 1) return undefined
  const window = prices.slice(-(period + 1))
  let gains = 0
  let losses = 0

  for (let index = 1; index < window.length; index += 1) {
    const change = window[index] - window[index - 1]
    if (change > 0) gains += change
    if (change < 0) losses += Math.abs(change)
  }

  // No movement at all is no information, not maximum overheat. Checking `losses === 0`
  // first returned 100 for a perfectly flat window, which the price sector read as
  // "overheated" and turned into a sell vote out of nothing.
  if (gains === 0 && losses === 0) return undefined
  if (losses === 0) return 100
  if (gains === 0) return 0
  const relativeStrength = (gains / period) / (losses / period)
  return round(100 - (100 / (1 + relativeStrength)), 1)
}

export function calculateSessionVwap(
  bars: readonly Pick<MarketBar, 'close' | 'volume' | 'vwap'>[],
): number | undefined {
  if (bars.some((bar) => bar.volume > 0 && bar.vwap === undefined)) return undefined
  const providerVwapBars = bars.filter((bar) => bar.vwap !== undefined && bar.volume > 0)
  const totals = providerVwapBars.reduce(
    (state, bar) => ({
      value: state.value + (bar.vwap as number) * bar.volume,
      volume: state.volume + bar.volume,
    }),
    { value: 0, volume: 0 },
  )
  return totals.volume > 0 ? round(totals.value / totals.volume) : undefined
}

export function drawdown(prices: readonly number[], periods: number): number | undefined {
  const window = prices.slice(-periods)
  const current = window.at(-1)
  if (current === undefined || window.length === 0) return undefined
  const peak = Math.max(...window)
  return peak === 0 ? undefined : round(((current / peak) - 1) * 100)
}

export function realizedVolatilityPercent(prices: readonly number[], periods = 20): number | undefined {
  const window = prices.slice(-(periods + 1))
  if (window.length <= periods) return undefined
  const returns = window.slice(1).map((price, index) => Math.log(price / window[index]))
  const mean = returns.reduce((total, value) => total + value, 0) / returns.length
  const variance = returns.reduce((total, value) => total + ((value - mean) ** 2), 0) / returns.length
  return round(Math.sqrt(variance) * Math.sqrt(252) * 100)
}

export function freshnessState(timestamp: string | undefined, declaredDelayMinutes: number, now = new Date()): Freshness {
  if (!timestamp || Number.isNaN(Date.parse(timestamp))) return 'unavailable'
  const expectedAt = latestExpectedNyseBarAt(now, declaredDelayMinutes)
  const comparisonTime = expectedAt?.getTime() ?? now.getTime() - (declaredDelayMinutes * 60_000)
  return Date.parse(timestamp) >= comparisonTime - (15 * 60_000) ? 'fresh' : 'stale'
}

const NEW_YORK_CLOCK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function newYorkParts(value: Date): Readonly<Record<string, string>> {
  return Object.fromEntries(NEW_YORK_CLOCK.formatToParts(value).map((part) => [part.type, part.value]))
}

function priorOpenSessionClose(date: string): Date | undefined {
  const cursor = new Date(`${date}T12:00:00.000Z`)
  for (let offset = 1; offset <= 10; offset += 1) {
    const candidateDate = new Date(cursor.getTime() - offset * 86_400_000).toISOString().slice(0, 10)
    const window = getNyseSessionWindow(candidateDate)
    if (window) return new Date(new Date(window.closeAt).getTime() - 5 * 60_000)
  }
  return undefined
}

function latestExpectedNyseBarAt(now: Date, declaredDelayMinutes: number): Date | undefined {
  const parts = newYorkParts(now)
  const date = `${parts.year}-${parts.month}-${parts.day}`
  const tradingDay = getNyseTradingDay(date)
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  const closeMinutes = tradingDay.closeTimeEt === '13:00' ? 13 * 60 : 16 * 60

  if (declaredDelayMinutes >= 12 * 60) {
    if (tradingDay.status === 'OPEN' && minutes >= closeMinutes + 15) {
      const window = getNyseSessionWindow(date)
      return window ? new Date(new Date(window.closeAt).getTime() - 5 * 60_000) : undefined
    }
    return priorOpenSessionClose(date)
  }

  if (tradingDay.status === 'OPEN' && minutes >= 9 * 60 + 30) {
    if (minutes < 9 * 60 + 30 + declaredDelayMinutes + 5) return priorOpenSessionClose(date)
    if (minutes < closeMinutes + declaredDelayMinutes) {
      return new Date(now.getTime() - declaredDelayMinutes * 60_000)
    }
    const window = getNyseSessionWindow(date)
    return window ? new Date(new Date(window.closeAt).getTime() - 5 * 60_000) : undefined
  }
  return priorOpenSessionClose(date)
}

/** Average volume over the `periods` bars before the most recent one, so a partial in-progress bar never drags the baseline down. */
export function averageVolume(bars: readonly Pick<MarketBar, 'volume'>[], periods: number): number | undefined {
  const window = bars.slice(-(periods + 1), -1)
  if (window.length === 0) return undefined
  return round(window.reduce((sum, bar) => sum + bar.volume, 0) / window.length, 0)
}

export function intradaySessionHighDrawdown(bars: readonly Pick<MarketBar, 'high' | 'close'>[]): number | undefined {
  if (bars.length === 0) return undefined
  const sessionHigh = Math.max(...bars.map((bar) => bar.high))
  const current = bars.at(-1)?.close
  if (current === undefined || sessionHigh === 0) return undefined
  return round(((current / sessionHigh) - 1) * 100)
}

export function trackingDeviation(
  leveragedDailyReturn: number | undefined,
  underlyingDailyReturn: number | undefined,
  targetMultiple: number,
): number | undefined {
  if (leveragedDailyReturn === undefined || underlyingDailyReturn === undefined) return undefined
  return round(leveragedDailyReturn - (targetMultiple * underlyingDailyReturn))
}

export function simpleMovingAverage(closes: readonly number[], period: number): number | undefined {
  if (closes.length < period || period < 1) return undefined
  const window = closes.slice(-period)
  return round(window.reduce((sum, value) => sum + value, 0) / period)
}

/** A trailing series of 20-day realized volatility readings, one per day the window can be computed for — used to rank today's volatility against its own recent history. */
export function rollingRealizedVolSeries(closes: readonly number[], window = 20): number[] {
  const series: number[] = []
  for (let end = window + 1; end <= closes.length; end += 1) {
    const vol = realizedVolatilityPercent(closes.slice(0, end), window)
    if (vol !== undefined) series.push(vol)
  }
  return series
}

/** Percentage of `series` at or below `value` — a simple, explainable stand-in for "today's percentile rank". */
export function percentileRank(series: readonly number[], value: number): number | undefined {
  if (series.length === 0) return undefined
  const atOrBelow = series.filter((entry) => entry <= value).length
  return round((atOrBelow / series.length) * 100, 0)
}
