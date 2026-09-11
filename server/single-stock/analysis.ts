import type { MarketBar } from '../providers/types.ts'
import { getNyseSessionWindow, isNyseTradingDay } from '../market/nyse-calendar.ts'

export interface PartialObservation {
  readonly latestClose: number
  readonly dailyChangePct: number
  readonly return20dPct: number
  readonly relativeVolume20d: number
  readonly realizedVolatility20dPct: number
  readonly spyReturn20dPct: number
  readonly relativeStrength20dPct: number
  readonly alignedSessions: 21
}

export type ComputedSingleStockAnalysis =
  | { readonly capabilityCoverage: 'PARTIAL'; readonly marketDataAt: string; readonly observation: PartialObservation }
  | { readonly capabilityCoverage: 'QUOTE_ONLY'; readonly marketDataAt: string; readonly quote: { readonly latestClose: number; readonly dailyChangePct: number } | null; readonly reason: string }

const newYorkDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function buildSingleStockAnalysis(
  stockBars: readonly MarketBar[],
  spyBars: readonly MarketBar[],
  now: Date,
): ComputedSingleStockAnalysis {
  const expectedLatestDate = expectedLatestNyseDailyDate(now)
  const stockByDate = completedBarsByDate(stockBars, expectedLatestDate)
  const spyByDate = completedBarsByDate(spyBars, expectedLatestDate)
  const dates = [...stockByDate.keys()].filter((date) => spyByDate.has(date)).sort()
  const latestStockBar = [...stockByDate.values()].at(-1)
  if (!latestStockBar || !isValidBar(latestStockBar)) throw new Error('没有有效的已完成单股日线')

  if (dates.length < 21) {
    const stockHistory = [...stockByDate.values()]
    return Object.freeze({
      capabilityCoverage: 'QUOTE_ONLY',
      marketDataAt: latestStockBar.timestamp,
      quote: stockHistory.length >= 2 ? Object.freeze({
        latestClose: round(latestStockBar.close, 4),
        dailyChangePct: percentChange(stockHistory.at(-1)?.close, stockHistory.at(-2)?.close),
      }) : null,
      reason: '至少需要 21 个已完成且与 SPY 对齐的交易日，当前样本不足',
    })
  }

  const selectedDates = dates.slice(-21)
  const stock = selectedDates.map((date) => stockByDate.get(date) as MarketBar)
  const spy = selectedDates.map((date) => spyByDate.get(date) as MarketBar)
  if (![...stock, ...spy].every(isValidBar)) throw new Error('日线包含无效价格或成交量')
  const latest = stock[20]
  const stockReturn = percentChange(latest.close, stock[0].close)
  const spyReturn = percentChange(spy[20].close, spy[0].close)
  const averagePriorVolume = stock.slice(0, 20).reduce((sum, value) => sum + value.volume, 0) / 20
  const logReturns = stock.slice(1).map((value, index) => Math.log(value.close / stock[index].close))
  const mean = logReturns.reduce((sum, value) => sum + value, 0) / logReturns.length
  const variance = logReturns.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / (logReturns.length - 1)

  return Object.freeze({
    capabilityCoverage: 'PARTIAL',
    marketDataAt: latest.timestamp,
    observation: Object.freeze({
      latestClose: round(latest.close, 4),
      dailyChangePct: percentChange(latest.close, stock[19].close),
      return20dPct: stockReturn,
      relativeVolume20d: round(latest.volume / averagePriorVolume, 2),
      realizedVolatility20dPct: round(Math.sqrt(variance) * Math.sqrt(252) * 100, 2),
      spyReturn20dPct: spyReturn,
      relativeStrength20dPct: round(stockReturn - spyReturn, 2),
      alignedSessions: 21,
    }),
  })
}

function completedBarsByDate(bars: readonly MarketBar[], expectedLatestDate: string): Map<string, MarketBar> {
  return new Map(bars
    .filter(isValidBar)
    .map((bar) => [toNewYorkDate(bar.timestamp), bar] as const)
    .filter(([date]) => isNyseTradingDay(date) && date <= expectedLatestDate)
    .sort(([left], [right]) => left.localeCompare(right)))
}

export function expectedLatestNyseDailyDate(now: Date): string {
  const currentDate = toNewYorkDate(now.toISOString())
  const cursor = new Date(`${currentDate}T12:00:00.000Z`)
  for (let offset = 0; offset < 14; offset += 1) {
    const date = cursor.toISOString().slice(0, 10)
    const window = getNyseSessionWindow(date)
    if (window && Date.parse(window.closeAt) + (15 * 60 * 1000) <= now.getTime()) return date
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  throw new Error('无法确定最近完成的 NYSE 日线日期')
}

function toNewYorkDate(timestamp: string): string {
  const parts = newYorkDateFormatter.formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function isValidBar(bar: MarketBar): boolean {
  return Number.isFinite(bar.close) && bar.close > 0 && Number.isFinite(bar.volume) && bar.volume > 0
    && !Number.isNaN(Date.parse(bar.timestamp))
}

function percentChange(current: number | undefined, previous: number | undefined): number {
  if (!current || !previous || !Number.isFinite(current) || !Number.isFinite(previous)) return 0
  return round(((current / previous) - 1) * 100, 2)
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round((value + Number.EPSILON) * scale) / scale
}
