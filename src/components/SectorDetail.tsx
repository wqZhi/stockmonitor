import { sectors, type DetailRow } from '../data/dashboard'
import type { CoreAssetId, SectorId } from '../types'

interface SectorDetailProps {
  asset: CoreAssetId
  sector: SectorId
  details?: Record<SectorId, readonly DetailRow[]>
}

export function SectorDetail({ asset, sector, details }: SectorDetailProps) {
  const sectorName = sectors.find((item) => item.id === sector)?.label ?? sector
  const rows = details?.[sector] ?? []

  return (
    <section className="detail-panel" aria-labelledby="detail-title">
      <div className="section-heading">
        <div><h2 id="detail-title">{asset} · {sectorName}</h2><p>查看所选板块投票背后的阈值与当前读数。</p></div>
        <span>真实计算</span>
      </div>
      {rows.length === 0 ? (
        <div className="detail-empty" role="status">暂无 {asset} 的真实证据，本板块不使用其他标的或占位值替代。</div>
      ) : <table className="detail-table">
        <thead><tr><th>指标</th><th>当前值</th><th>阈值 / 分位</th><th>趋势</th><th>贡献</th><th>数据状态</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.metric}>
              <th scope="row">{row.metric}</th><td>{row.current}</td><td>{row.threshold}</td><td>{row.trend}</td><td>{row.contribution}</td><td>{row.freshness}</td>
            </tr>
          ))}
        </tbody>
      </table>}
    </section>
  )
}
