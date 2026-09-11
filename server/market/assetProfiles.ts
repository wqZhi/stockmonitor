import type { AssetProfile } from '../../src/data/assetProfile.ts'
import { normalizeMarketSymbol, type CoreAssetId } from '../../src/types.ts'

const ALL_SECTORS = ['price', 'volatility', 'breadth', 'rotation', 'crossAsset', 'sentiment'] as const

export const ASSET_PROFILES: Readonly<Record<CoreAssetId, AssetProfile>> = Object.freeze({
  SPY: freezeProfile({
    symbol: normalizeMarketSymbol('SPY'),
    displayName: '标普 500 ETF',
    assetType: 'BROAD_MARKET_ETF',
    benchmarkSymbols: [normalizeMarketSymbol('SPY')],
    enabledSectors: ALL_SECTORS,
    ruleProfileId: 'core-etf-v1',
  }),
  QQQ: freezeProfile({
    symbol: normalizeMarketSymbol('QQQ'),
    displayName: '纳斯达克 100 ETF',
    assetType: 'INDEX_THEME_ETF',
    benchmarkSymbols: [normalizeMarketSymbol('SPY')],
    enabledSectors: ALL_SECTORS,
    ruleProfileId: 'core-etf-v1',
  }),
  SMH: freezeProfile({
    symbol: normalizeMarketSymbol('SMH'),
    displayName: '半导体 ETF',
    assetType: 'INDEX_THEME_ETF',
    benchmarkSymbols: [normalizeMarketSymbol('QQQ')],
    enabledSectors: ALL_SECTORS,
    ruleProfileId: 'core-etf-v1',
  }),
})

export interface AssetProfileRegistry {
  get(symbol: string): AssetProfile | undefined
  list(): readonly AssetProfile[]
  withProfile(profile: AssetProfile): AssetProfileRegistry
}

export function createAssetProfileRegistry(inputProfiles: readonly AssetProfile[]): AssetProfileRegistry {
  const profiles = Object.freeze(inputProfiles.map(freezeProfile))
  const profilesBySymbol = new Map(profiles.map((profile) => [profile.symbol, profile]))

  if (profilesBySymbol.size !== profiles.length) throw new Error('存在重复的市场代码')

  return Object.freeze({
    get(symbol: string) {
      try {
        return profilesBySymbol.get(normalizeMarketSymbol(symbol))
      } catch {
        return undefined
      }
    },
    list() {
      return profiles
    },
    withProfile(profile: AssetProfile) {
      const normalizedSymbol = normalizeMarketSymbol(profile.symbol)
      if (profilesBySymbol.has(normalizedSymbol)) throw new Error(`重复的市场代码：${normalizedSymbol}`)
      return createAssetProfileRegistry([...profiles, profile])
    },
  })
}

function freezeProfile(profile: AssetProfile): AssetProfile {
  const displayName = profile.displayName.trim()
  const ruleProfileId = profile.ruleProfileId.trim()
  if (!displayName) throw new Error('资产显示名称不能为空')
  if (!ruleProfileId) throw new Error('规则配置 ID 不能为空')
  if (profile.enabledSectors.length === 0) throw new Error('至少需要一个适用分析板块')
  if (new Set(profile.enabledSectors).size !== profile.enabledSectors.length) {
    throw new Error('适用分析板块不能重复')
  }

  return Object.freeze({
    ...profile,
    symbol: normalizeMarketSymbol(profile.symbol),
    displayName,
    ruleProfileId,
    benchmarkSymbols: Object.freeze(profile.benchmarkSymbols.map(normalizeMarketSymbol)),
    enabledSectors: Object.freeze([...profile.enabledSectors]),
  })
}

export const ASSET_PROFILE_REGISTRY = createAssetProfileRegistry([
  ASSET_PROFILES.SPY,
  ASSET_PROFILES.QQQ,
  ASSET_PROFILES.SMH,
])
