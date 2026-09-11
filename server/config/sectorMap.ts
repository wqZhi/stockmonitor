import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface SectorMapThresholds {
  /** Shallower than this and the decomposition is not worth running. */
  readonly minimumDrawdownPct: number
  /** Sector minus market: at or below this, the sector itself is in decline. */
  readonly sectorLedGapPct: number
  /** Stock minus sector, used when the sector is healthy. */
  readonly stockSpecificGapPct: number
  /** Stock minus sector, used when the sector is already falling — beta alone explains
   * a large gap there, so an outlier must be far wider before it counts as company-specific. */
  readonly outlierWithinSectorGapPct: number
}

export interface SectorMap {
  readonly version: string
  readonly thresholds: SectorMapThresholds
  readonly sectorEtfs: Readonly<Record<string, string>>
  readonly tickers: Readonly<Record<string, string>>
}

const SECTOR_MAP_PATH = fileURLToPath(new URL('../../config/sector-map.json', import.meta.url))

let cached: SectorMap | undefined

export function loadSectorMap(path: string = SECTOR_MAP_PATH): SectorMap {
  if (path !== SECTOR_MAP_PATH) return parse(readFileSync(path, 'utf-8'))
  cached ??= parse(readFileSync(SECTOR_MAP_PATH, 'utf-8'))
  return cached
}

function parse(raw: string): SectorMap {
  const value = JSON.parse(raw) as SectorMap
  for (const [ticker, etf] of Object.entries(value.tickers)) {
    if (!(etf in value.sectorEtfs)) {
      throw new Error(`sector-map: ${ticker} 指向未定义的行业 ETF ${etf}`)
    }
  }
  return value
}

/** The sector ETF for a symbol, or undefined when the symbol is not mapped. */
export function sectorEtfFor(symbol: string, map: SectorMap = loadSectorMap()): string | undefined {
  const upper = symbol.toUpperCase()
  // A sector ETF is its own sector, so comparing SMH with SMH is a no-op rather than a gap.
  return upper in map.sectorEtfs ? upper : map.tickers[upper]
}

/** Every sector ETF that must be fetched for decomposition to work. */
export function sectorEtfSymbols(map: SectorMap = loadSectorMap()): readonly string[] {
  return Object.keys(map.sectorEtfs)
}
