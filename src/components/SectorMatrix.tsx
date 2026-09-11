import type { AssetSnapshot } from '../data/dashboard'
import { sectors } from '../data/dashboard'
import type { CoreAssetId, SectorId } from '../types'

interface SectorMatrixProps {
  assets: readonly AssetSnapshot[]
  selectedAsset: CoreAssetId
  selectedSector: SectorId
  onSelect: (asset: CoreAssetId, sector: SectorId) => void
}

function cellCopy(vote: AssetSnapshot['votes'][number]) {
  if (vote.direction === 'NEUTRAL') return vote.strength === 'NORMAL' ? '正常' : '观察'
  const direction = vote.direction === 'BUY' ? '买方' : '卖方'
  const strength = vote.strength === 'EXTREME' ? '极端' : vote.strength === 'WATCH' ? '观察' : '正常'
  return `${strength} · ${direction}`
}

export function SectorMatrix({ assets, selectedAsset, selectedSector, onSelect }: SectorMatrixProps) {
  return (
    <section className="matrix-panel" aria-labelledby="matrix-title">
      <div className="section-heading">
        <div><h2 id="matrix-title">信号板块矩阵</h2><p>每个板块只计一票。点击格子可查看该票背后的指标证据。</p></div>
        <span>6 个板块 × 3 个标的</span>
      </div>
      <div className="matrix-table-wrap">
        <table className="sector-matrix">
          <thead>
            <tr><th>信号板块</th>{assets.map((asset) => <th key={asset.id}>{asset.id}</th>)}</tr>
          </thead>
          <tbody>
            {sectors.map((sector) => (
              <tr key={sector.id}>
                <th scope="row">{sector.label}</th>
                {assets.map((asset) => {
                  const vote = asset.votes.find((item) => item.sector === sector.id)
                  if (!vote) return <td key={asset.id}>暂无数据</td>
                  const selected = asset.id === selectedAsset && sector.id === selectedSector
                  return (
                    <td key={asset.id}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        aria-label={`${asset.id} ${sector.label}：${cellCopy(vote)}，${vote.label}`}
                        className={`matrix-cell matrix-${vote.direction.toLowerCase()} matrix-${vote.strength.toLowerCase()} ${selected ? 'is-selected' : ''}`}
                        onClick={() => onSelect(asset.id, sector.id)}
                      >
                        <span>{cellCopy(vote)}</span><small>{vote.label}</small>
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
