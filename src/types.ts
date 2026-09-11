export const CORE_ASSET_IDS = ['SPY', 'QQQ', 'SMH'] as const

export type CoreAssetId = (typeof CORE_ASSET_IDS)[number]
declare const marketSymbolBrand: unique symbol
export type MarketSymbol = string & { readonly [marketSymbolBrand]: true }

/** @deprecated Use CoreAssetId for the fixed dashboard compatibility flow. */
export type AssetId = CoreAssetId

export function isCoreAssetId(value: string): value is CoreAssetId {
  return (CORE_ASSET_IDS as readonly string[]).includes(value)
}

export function normalizeMarketSymbol(value: string): MarketSymbol {
  const normalized = value.trim().toUpperCase()
  if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(normalized)) {
    throw new Error('市场代码格式无效')
  }
  return normalized as MarketSymbol
}

export type Direction = 'BUY' | 'SELL' | 'NEUTRAL' | 'CONFLICT'

export type SignalStage =
  | 'NORMAL'
  | 'WATCH'
  | 'SETUP'
  | 'CONFIRMED'
  | 'INVALIDATED'

export type SectorId =
  | 'price'
  | 'volatility'
  | 'breadth'
  | 'rotation'
  | 'crossAsset'
  | 'sentiment'

export interface SectorVote {
  sector: SectorId
  direction: Exclude<Direction, 'NEUTRAL' | 'CONFLICT'> | 'NEUTRAL'
  strength: 'NORMAL' | 'WATCH' | 'EXTREME'
  label: string
  /** Raw numeric input used to compare post-Setup improvement without parsing labels. */
  value?: number
  /** Current price/VWAP relation, persisted with the price vote for transition checks. */
  vwapDistance?: number
}
