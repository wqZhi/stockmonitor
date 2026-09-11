import { createSecTickerMapLoader, type SecTickerMapLoader } from '../opportunity/sec-ticker-map.ts'

/**
 * ticker -> CIK, reversing the official SEC map the opportunity worker already loads.
 *
 * The map is fetched once per process and cached. `single_stock_profiles` has no CIK
 * column and adding one would need a migration plus a backfill for a value that SEC
 * publishes authoritatively, so the lookup reuses the existing loader instead.
 *
 * Returns undefined for anything not in the official file — newly listed symbols and
 * most ADRs land here, and an absent CIK must read as "cannot check" rather than a
 * guessed identifier pointing at some other company's filings.
 */
export interface CikLookup {
  readonly cikFor: (symbol: string) => Promise<string | undefined>
}

export function createCikLookup(userAgent: string | undefined, loader?: SecTickerMapLoader): CikLookup {
  let cached: Promise<ReadonlyMap<string, string>> | undefined

  const build = async (): Promise<ReadonlyMap<string, string>> => {
    const source = loader ?? createSecTickerMapLoader({ userAgent: userAgent ?? '' })
    const records = await source.load()
    const map = new Map<string, string>()
    const ambiguous = new Set<string>()
    for (const { ticker, cik } of records) {
      const key = ticker.toUpperCase()
      // One ticker resolving to two CIKs is unresolvable here; drop it rather than
      // silently reading the wrong company's balance sheet.
      if (map.has(key) && map.get(key) !== cik) ambiguous.add(key)
      else map.set(key, cik)
    }
    for (const key of ambiguous) map.delete(key)
    return map
  }

  return Object.freeze({
    cikFor: async (symbol: string) => {
      try {
        cached ??= build()
        return (await cached).get(symbol.toUpperCase())
      } catch {
        // The map being unavailable degrades the safety check to "unknown"; it must
        // never take down the rest of the single-stock analysis.
        cached = undefined
        return undefined
      }
    },
  })
}
