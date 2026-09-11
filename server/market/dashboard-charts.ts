import type { ChartPoint, ChartRange, ChartRanges } from '../../src/api/dashboard.ts'
import type { MarketBar } from '../providers/types.ts'
import { round } from './metrics.ts'
import { getNyseSessionWindow, getNyseTradingDay } from './nyse-calendar.ts'

const NEW_YORK_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function easternParts(timestamp: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    NEW_YORK_PARTS.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]),
  )
}

function easternDate(timestamp: string): string {
  const parts = easternParts(timestamp)
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function isRegularSessionBar(timestamp: string): boolean {
  if (Number.isNaN(Date.parse(timestamp))) return false
  const parts = easternParts(timestamp)
  const day = getNyseTradingDay(`${parts.year}-${parts.month}-${parts.day}`)
  if (day.status !== 'OPEN') return false
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  const closeMinutes = day.closeTimeEt === '13:00' ? 13 * 60 : 16 * 60
  return minutes >= 9 * 60 + 30 && minutes < closeMinutes
}

export function selectLatestRegularSession(bars: readonly MarketBar[]): readonly MarketBar[] {
  const regularBars = [...bars]
    .filter((bar) => isRegularSessionBar(bar.timestamp))
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  const latest = regularBars.at(-1)
  if (!latest) return []
  const date = easternDate(latest.timestamp)
  return regularBars.filter((bar) => easternDate(bar.timestamp) === date)
}

function rollingVolatility(
  bars: readonly MarketBar[],
  index: number,
  window: number,
  annualPeriods: number,
): number | undefined {
  if (index < window) return undefined
  const closes = bars.slice(index - window, index + 1).map((bar) => bar.close)
  const returns = closes.slice(1).map((close, returnIndex) => Math.log(close / closes[returnIndex]))
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
  const variance = returns.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / returns.length
  return round(Math.sqrt(variance) * Math.sqrt(annualPeriods) * 100)
}

function intradayPoints(bars: readonly MarketBar[]): readonly ChartPoint[] {
  let cumulativeValue = 0
  let cumulativeVolume = 0
  let hasCompleteVwap = true
  return bars.map((bar, index) => {
    if (bar.volume > 0 && bar.vwap === undefined) hasCompleteVwap = false
    if (bar.vwap !== undefined) cumulativeValue += bar.vwap * bar.volume
    cumulativeVolume += bar.volume
    const volatility = rollingVolatility(bars, index, 12, 252 * 78)
    return {
      timestamp: bar.timestamp,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      ...(hasCompleteVwap && cumulativeVolume > 0 ? { vwap: round(cumulativeValue / cumulativeVolume) } : {}),
      ...(volatility === undefined ? {} : { volatility }),
    }
  })
}

function isPartialDailyBar(bar: MarketBar, asOf: Date): boolean {
  if (easternDate(bar.timestamp) !== easternDate(asOf.toISOString())) return false
  const session = getNyseSessionWindow(easternDate(bar.timestamp))
  if (!session) return false
  const finalFiveMinuteBarStartsAt = new Date(session.closeAt).getTime() - (5 * 60_000)
  return asOf.getTime() < finalFiveMinuteBarStartsAt
}

function dailyPoints(bars: readonly MarketBar[], count: number, asOf: Date): readonly ChartPoint[] {
  const sorted = [...bars].sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  const completed = sorted.filter((bar) => !isPartialDailyBar(bar, asOf))
  const allPoints = sorted.map((bar): ChartPoint => {
    const partial = isPartialDailyBar(bar, asOf)
    const completedIndex = completed.indexOf(bar)
    const volatility = partial || completedIndex < 0
      ? undefined
      : rollingVolatility(completed, completedIndex, 20, 252)
    return {
      timestamp: bar.timestamp,
      ...(partial ? { partial: true } : {}),
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      ...(bar.vwap === undefined ? {} : { vwap: bar.vwap }),
      ...(volatility === undefined ? {} : { volatility }),
    }
  })
  return allPoints.slice(-count)
}

const DAILY_RANGE_COUNTS: Readonly<Record<Exclude<ChartRange, '1D'>, number>> = {
  '5D': 5,
  '1M': 22,
  // 1M→6M was a 5.7x jump, the widest rung on the ladder, and the recorded signal
  // history falls straight into it: one month clips it, six months squashes it.
  '3M': 63,
  '6M': 126,
  '1Y': 252,
}

export function buildChartRanges(
  dailyBars: readonly MarketBar[],
  intradayBars: readonly MarketBar[],
  asOf = new Date(),
): ChartRanges {
  const latestSession = selectLatestRegularSession(intradayBars)
  return {
    '1D': intradayPoints(latestSession),
    '5D': dailyPoints(dailyBars, DAILY_RANGE_COUNTS['5D'], asOf),
    '1M': dailyPoints(dailyBars, DAILY_RANGE_COUNTS['1M'], asOf),
    '3M': dailyPoints(dailyBars, DAILY_RANGE_COUNTS['3M'], asOf),
    '6M': dailyPoints(dailyBars, DAILY_RANGE_COUNTS['6M'], asOf),
    '1Y': dailyPoints(dailyBars, DAILY_RANGE_COUNTS['1Y'], asOf),
  }
}
