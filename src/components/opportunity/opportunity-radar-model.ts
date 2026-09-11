import type { OpportunityListItemDto } from '../../api/opportunity'
import type { TrendListItemDto } from '../../api/trend'

export type RadarFilter = 'ALL' | 'CATALYST' | 'TREND' | 'WATCHLIST'
export type RadarItem = OpportunityListItemDto | TrendListItemDto

export function filterRadarItems(
  items: readonly RadarItem[],
  filter: RadarFilter,
  watchlistSymbols: readonly string[],
): readonly RadarItem[] {
  if (filter === 'TREND') return items.filter((item) => item.opportunityType === 'PRICE_TREND')
  if (filter === 'CATALYST') return items.filter((item) => item.opportunityType === 'CLINICAL_CATALYST')
  if (filter === 'WATCHLIST') {
    const watched = new Set(watchlistSymbols.map((symbol) => symbol.toUpperCase()))
    return items.filter((item) => watched.has(item.ticker.toUpperCase()))
  }
  return items
}

export function opportunityDimensions(item: OpportunityListItemDto): {
  readonly direction: string
  readonly strength: string
  readonly marketConfirmation: string
  readonly entryState: string
} {
  const marketConfirmation = item.freshness !== 'CURRENT'
    ? item.freshness === 'DELAYED' ? '延迟数据，无法确认' : '数据缺失，无法确认'
    : ({
        CONFIRMED: '规则条件已满足', CONFIRMING: '规则确认中', DIVERGING: '市场反应分化',
        UNCONFIRMED: '尚未满足规则', PENDING_DATA: '等待数据', DELAYED: '延迟数据，无法确认',
      } as Record<string, string>)[item.marketState] ?? '无法确认'
  const entryState = item.freshness !== 'CURRENT'
    ? '无法确认'
    : ({ EARLY: '早期观察', MOVING: '继续观察', EXTENDED: '反应延展', FADED: '反应减弱', UNKNOWN: '无法确认' } as Record<string, string>)[item.entryState] ?? '无法确认'

  return {
    direction: ({ POSITIVE: '正向', NEGATIVE: '负向', MIXED: '混合', UNKNOWN: '未知' } as Record<string, string>)[item.direction] ?? '未知',
    strength: ({ HIGH: '高', MEDIUM: '中', LOW: '低', UNKNOWN: '未知' } as Record<string, string>)[item.materiality] ?? '未知',
    marketConfirmation,
    entryState,
  }
}
