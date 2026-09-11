import type { AssetSnapshot } from '../data/dashboard'
import type { CoreAssetId } from '../types'
import { deriveSignal } from '../lib/signal'
import { DirectionStage } from './SignalLabels'

interface AssetSummaryProps {
  asset: AssetSnapshot
  selected: boolean
  onSelect: (id: CoreAssetId) => void
}

export function AssetSummary({ asset, selected, onSelect }: AssetSummaryProps) {
  const signal = deriveSignal(asset.votes)

  return (
    <button
      type="button"
      className={`asset-summary ${selected ? 'is-selected' : ''}`}
      onClick={() => onSelect(asset.id)}
      aria-pressed={selected}
    >
      <div className="asset-head">
        <div>
          <h2>{asset.id}</h2>
          <span>{asset.name}</span>
        </div>
        <div className="asset-price">
          <strong>{asset.price}</strong>
          <span className={`price-change price-${asset.changeDirection}`}>{asset.change}</span>
        </div>
      </div>
      <div className="asset-signal"><DirectionStage direction={asset.direction} stage={asset.stage} /></div>
      <div className="evidence-row">
        <div><span>买方证据</span><strong className="direction-buy">{signal.buyEvidence}<em>/ 6</em></strong></div>
        <div><span>卖方证据</span><strong className="direction-sell">{signal.sellEvidence}<em>/ 6</em></strong></div>
        <div><span>确认条件</span><strong className="confirmation-value">{asset.confirmations}<em>/ {asset.confirmationsRequired}</em></strong></div>
      </div>
      <div className="asset-source">{asset.source} · {asset.updated}</div>
    </button>
  )
}
