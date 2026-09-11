import type { CoreAssetId } from '../types'

export interface AssetTabsProps {
  readonly assetIds: readonly CoreAssetId[]
  readonly selected: CoreAssetId
  readonly onSelect: (asset: CoreAssetId) => void
  /** Non-core watchlist symbols, so one strip covers every selectable symbol. */
  readonly extraSymbols?: readonly string[]
  readonly onSelectSymbol?: (symbol: string) => void
  readonly onOpenWatchlist?: () => void
  readonly meta?: string
}

export function AssetTabs({ assetIds, selected, onSelect, extraSymbols, onSelectSymbol, onOpenWatchlist, meta }: AssetTabsProps) {
  return (
    <div className="quick-asset-bar">
      <div className="quick-asset-tabs" role="group" aria-label="选择焦点标的">
        {assetIds.map((assetId) => (
          <button type="button" key={assetId} aria-pressed={assetId === selected} onClick={() => onSelect(assetId)}>
            {assetId}
          </button>
        ))}
        {extraSymbols?.map((symbol) => (
          <button type="button" key={symbol} aria-pressed={false} onClick={() => onSelectSymbol?.(symbol)}>{symbol}</button>
        ))}
        {onOpenWatchlist && <button type="button" className="quick-asset-add" onClick={onOpenWatchlist}>+ 自选</button>}
      </div>
      {meta && <span className="quick-asset-source">{meta}</span>}
    </div>
  )
}
