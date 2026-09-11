import type { MarketBar } from '../providers/types.ts'
import { loadSectorMap, sectorEtfFor, type SectorMap } from '../config/sectorMap.ts'
import { drawdown } from './metrics.ts'

export const DRAWDOWN_LOOKBACK_SESSIONS = 252

export type DrawdownClassification =
  /** Not far enough off the high for the question to apply. */
  | 'NOT_IN_DRAWDOWN'
  /** The whole sector is down with it — the cyclical case. */
  | 'SECTOR_CYCLE'
  /** It is down far more than its sector — the company's own problem. */
  | 'STOCK_SPECIFIC'
  /** Sector and market fell together — a systemic move, not a stock story. */
  | 'BROAD_MARKET'
  /** No sector ETF is mapped for this symbol. */
  | 'UNMAPPED'
  | 'INSUFFICIENT_DATA'

export interface DrawdownDecomposition {
  readonly symbol: string
  readonly sectorEtf?: string
  readonly sectorLabel?: string
  readonly stockDrawdownPct?: number
  readonly sectorDrawdownPct?: number
  readonly marketDrawdownPct?: number
  /** Stock minus sector. Negative means the stock fell further than its sector. */
  readonly excessVsSectorPct?: number
  /** Sector minus market. Negative means the sector led the market down. */
  readonly sectorExcessVsMarketPct?: number
  readonly classification: DrawdownClassification
  readonly reason: string
}

/**
 * Splits a drawdown into stock, sector and market so the single question that matters
 * can be answered: is the whole sector down with it, or is it down alone?
 *
 * A -57% chart looks identical whether it is a memory-cycle trough that recovers or a
 * structurally declining business that does not. Price alone cannot tell them apart;
 * the sector comparison is the cheapest bit of information that can, and it needs no
 * data source beyond the daily bars already fetched.
 *
 * Thresholds live in `config/sector-map.json` and are provisional — they classify a
 * descriptive label, not a trade. Unmapped symbols and short histories are reported as
 * such rather than defaulted, so a missing comparison can never read as a clean one.
 */
export function decomposeDrawdown(
  symbol: string,
  bars: Partial<Record<string, readonly MarketBar[]>>,
  map: SectorMap = loadSectorMap(),
): DrawdownDecomposition {
  const closes = (series: readonly MarketBar[] | undefined): readonly number[] =>
    (series ?? []).map((bar) => bar.close)

  const stockDrawdownPct = drawdown(closes(bars[symbol.toUpperCase()]), DRAWDOWN_LOOKBACK_SESSIONS)
  const marketDrawdownPct = drawdown(closes(bars.SPY), DRAWDOWN_LOOKBACK_SESSIONS)
  if (stockDrawdownPct === undefined) {
    return { symbol, classification: 'INSUFFICIENT_DATA', reason: '缺少足够的日线历史' }
  }

  const sectorEtf = sectorEtfFor(symbol, map)
  if (sectorEtf === undefined) {
    return {
      symbol, stockDrawdownPct, marketDrawdownPct,
      classification: 'UNMAPPED',
      reason: '未收录行业归属，不做行业对比',
    }
  }

  const sectorLabel = map.sectorEtfs[sectorEtf]
  const sectorDrawdownPct = drawdown(closes(bars[sectorEtf]), DRAWDOWN_LOOKBACK_SESSIONS)
  const base = { symbol, sectorEtf, sectorLabel, stockDrawdownPct, sectorDrawdownPct, marketDrawdownPct }

  if (stockDrawdownPct > map.thresholds.minimumDrawdownPct) {
    return { ...base, classification: 'NOT_IN_DRAWDOWN', reason: `距高点 ${stockDrawdownPct}%，尚未进入回撤区间` }
  }
  if (sectorDrawdownPct === undefined || marketDrawdownPct === undefined) {
    return { ...base, classification: 'INSUFFICIENT_DATA', reason: `缺少 ${sectorEtf} 或 SPY 的日线历史` }
  }

  const excessVsSectorPct = round(stockDrawdownPct - sectorDrawdownPct)
  const sectorExcessVsMarketPct = round(sectorDrawdownPct - marketDrawdownPct)
  const full = { ...base, excessVsSectorPct, sectorExcessVsMarketPct }

  // The sector is checked first on purpose. The question is "did the sector fall with
  // it", and a high-beta pure play always falls further than its broad sector ETF — that
  // gap is beta, not a company problem. Only an outlier far beyond ordinary beta counts
  // as company-specific once the sector is itself in a decline.
  const sectorIsDeclining = sectorExcessVsMarketPct <= map.thresholds.sectorLedGapPct
  if (sectorIsDeclining) {
    if (excessVsSectorPct <= map.thresholds.outlierWithinSectorGapPct) {
      return {
        ...full,
        classification: 'STOCK_SPECIFIC',
        reason: `${sectorLabel}虽在下跌，但它比 ${sectorEtf} 还多跌 ${Math.abs(excessVsSectorPct)}%，超出 beta 可解释范围`,
      }
    }
    return {
      ...full,
      classification: 'SECTOR_CYCLE',
      reason: `${sectorLabel}整体比大盘多跌 ${Math.abs(sectorExcessVsMarketPct)}%，属板块级下跌`,
    }
  }
  if (excessVsSectorPct <= map.thresholds.stockSpecificGapPct) {
    return {
      ...full,
      classification: 'STOCK_SPECIFIC',
      reason: `${sectorLabel}（${sectorEtf}）未同步下跌，它却多跌 ${Math.abs(excessVsSectorPct)}%，属公司自身问题`,
    }
  }
  return {
    ...full,
    classification: 'BROAD_MARKET',
    reason: '个股、行业与大盘跌幅接近，属系统性回撤',
  }
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}
