import type { WatchlistItem } from '../api/watchlist'
import type { MarketSymbol } from '../types'
import { CapabilityBadge } from './CapabilityBadge'

interface WatchlistBarProps {
  readonly items: readonly WatchlistItem[]
  readonly selectedSymbol: MarketSymbol
  readonly loading: boolean
  readonly error?: string
  readonly onSelect: (symbol: MarketSymbol) => void
  readonly onOpenManager: () => void
}

export function WatchlistBar({ items, selectedSymbol, loading, error, onSelect, onOpenManager }: WatchlistBarProps) {
  return (
    <section className="watchlist-bar" aria-label="股票与 ETF 自选列表" aria-busy={loading}>
      <div className="watchlist-heading">
        <div><strong>股票与 ETF 自选</strong><span>核心 ETF 优先 · 单股仅部分观察</span></div>
        <button type="button" onClick={onOpenManager}>管理自选</button>
      </div>
      {error ? <span className="watchlist-inline-error" role="status">自选列表暂不可用：{error}</span> : (
        <div className="watchlist-symbols">
          {items.map((item) => (
            <button type="button" key={item.symbol} aria-pressed={item.symbol === selectedSymbol} onClick={() => onSelect(item.symbol)}>
              <strong>{item.symbol}</strong>
              <span>{item.quote ? `${item.quote.price.toFixed(2)} · ${item.quote.changePct >= 0 ? '+' : ''}${item.quote.changePct.toFixed(2)}%` : item.displayName}</span>
              {!item.isCoreAsset && <CapabilityBadge coverage={item.assessment.capabilityCoverage} />}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
