import type { BarsBySymbol } from '../providers/types.ts'
import type { WatchlistQuote } from '../db/watchlist-repository.ts'

const STALE_AFTER_MILLISECONDS = 30 * 60 * 1000

export function buildWatchlistQuotes(
  barsBySymbol: BarsBySymbol,
  now: Date = new Date(),
): Readonly<Record<string, WatchlistQuote>> {
  const quotes = Object.entries(barsBySymbol).flatMap(([symbol, bars]) => {
    const latest = bars.at(-1)
    const previous = bars.at(-2)
    if (!latest || !previous || previous.close === 0 || Number.isNaN(Date.parse(latest.timestamp))) return []
    const changePct = Math.round(((latest.close / previous.close) - 1) * 10_000) / 100
    const quote: WatchlistQuote = Object.freeze({
      price: latest.close,
      changePct,
      marketDataAt: latest.timestamp,
      cadence: 'delayed-15m',
      stale: now.getTime() - Date.parse(latest.timestamp) > STALE_AFTER_MILLISECONDS,
    })
    return [[symbol, quote] as const]
  })
  return Object.freeze(Object.fromEntries(quotes))
}
