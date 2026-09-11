import type { MarketBar } from '../providers/types.ts'

/**
 * Swing-pivot support/resistance. Display-only: these levels never enter voting,
 * staging, or any gate — same standing as the valuation percentile added in Phase 5.
 * Letting a level gate anything would require replay evidence and a new ruleVersion.
 */
export interface PriceLevel {
  /** Pivot price that anchors the cluster. Always a price the market actually traded. */
  readonly price: number
  /** Independent swing pivots inside the cluster band. 1 = touched once, not a zone yet. */
  readonly touches: number
  /** Timestamp of the most recent pivot in the cluster. */
  readonly lastTouchedAt: string
  /** Distance from spot, signed toward the level (support negative, resistance positive). */
  readonly distancePct: number
}

export interface PriceLevels {
  readonly support?: PriceLevel
  readonly resistance?: PriceLevel
}

export interface PriceLevelOptions {
  /** Bars required on each side for a bar to count as a pivot. */
  readonly pivotWindow?: number
  /** Pivots within this fraction of each other are the same level. */
  readonly clusterBand?: number
  /** How many trailing daily bars to scan. */
  readonly lookbackBars?: number
}

const DEFAULTS = { pivotWindow: 5, clusterBand: 0.0075, lookbackBars: 252 } as const

interface Pivot {
  readonly price: number
  readonly timestamp: string
}

function findPivots(bars: readonly MarketBar[], window: number, kind: 'high' | 'low'): readonly Pivot[] {
  const pivots: Pivot[] = []
  for (let index = window; index < bars.length - window; index += 1) {
    const candidate = bars[index][kind]
    if (!Number.isFinite(candidate)) continue
    let dominates = true
    for (let offset = -window; offset <= window && dominates; offset += 1) {
      if (offset === 0) continue
      const neighbour = bars[index + offset][kind]
      if (!Number.isFinite(neighbour)) { dominates = false; break }
      dominates = kind === 'high' ? candidate >= neighbour : candidate <= neighbour
    }
    if (dominates) pivots.push({ price: candidate, timestamp: bars[index].timestamp })
  }
  return pivots
}

/**
 * ponytail: O(n²) over pivots (~50 for a trading year), so a plain scan beats an
 * index. Revisit only if the lookback grows by an order of magnitude.
 */
function strongestCluster(pivots: readonly Pivot[], spot: number, band: number, side: 'support' | 'resistance'): PriceLevel | undefined {
  const candidates = pivots.filter((pivot) => (side === 'support' ? pivot.price < spot : pivot.price > spot))
  let best: PriceLevel | undefined
  for (const anchor of candidates) {
    const cluster = candidates.filter((pivot) => Math.abs(pivot.price - anchor.price) <= anchor.price * band)
    const level: PriceLevel = {
      price: anchor.price,
      touches: cluster.length,
      lastTouchedAt: cluster.reduce((latest, pivot) => (pivot.timestamp > latest ? pivot.timestamp : latest), cluster[0].timestamp),
      distancePct: (anchor.price - spot) / spot,
    }
    // More touches wins; equal strength falls back to the level closest to spot,
    // because a distant level is not the one price is currently negotiating.
    if (!best
      || level.touches > best.touches
      || (level.touches === best.touches && Math.abs(level.distancePct) < Math.abs(best.distancePct))) {
      best = level
    }
  }
  return best
}

/**
 * Returns undefined per side when no pivot exists there — a symbol at a 252-day high
 * genuinely has no overhead pivot. Callers must render that as unknown, never as a
 * fabricated level.
 */
export function findPriceLevels(
  bars: readonly MarketBar[],
  spot: number,
  options: PriceLevelOptions = {},
): PriceLevels {
  const pivotWindow = options.pivotWindow ?? DEFAULTS.pivotWindow
  const clusterBand = options.clusterBand ?? DEFAULTS.clusterBand
  const lookbackBars = options.lookbackBars ?? DEFAULTS.lookbackBars
  if (!Number.isFinite(spot) || spot <= 0) return {}
  const scanned = bars.slice(-lookbackBars)
  if (scanned.length < pivotWindow * 2 + 1) return {}
  return {
    support: strongestCluster(findPivots(scanned, pivotWindow, 'low'), spot, clusterBand, 'support'),
    resistance: strongestCluster(findPivots(scanned, pivotWindow, 'high'), spot, clusterBand, 'resistance'),
  }
}
