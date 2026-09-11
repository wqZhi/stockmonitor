import type { AssetSnapshot, DetailRow } from '../data/dashboard'
import type { SectorId, SectorVote } from '../types'

interface EvidenceRelationshipProps {
  asset: AssetSnapshot
  details?: Record<SectorId, readonly DetailRow[]>
}

const GROUPS: ReadonlyArray<{
  title: string
  sectors: readonly SectorId[]
}> = [
  { title: '价格与波动', sectors: ['price', 'volatility'] },
  { title: '宽度与轮动', sectors: ['breadth', 'rotation'] },
  { title: '跨资产确认', sectors: ['crossAsset'] },
  { title: '事件背景', sectors: ['sentiment'] },
]

const SECTOR_LABEL: Record<SectorId, string> = {
  price: '价格', volatility: '波动率', breadth: '市场宽度',
  rotation: '行业轮动', crossAsset: '跨资产', sentiment: '情绪与事件',
}

function voteTone(vote: SectorVote | undefined): string {
  if (!vote || vote.direction === 'NEUTRAL') return vote?.strength === 'NORMAL' || !vote ? 'neutral' : 'watch'
  return vote.direction === 'BUY' ? 'buy' : 'sell'
}

export function EvidenceRelationship({ asset, details }: EvidenceRelationshipProps) {
  const volatilityRows = details?.volatility ?? []
  const exactName = asset.id === 'SPY' ? 'VIX' : asset.id === 'QQQ' ? 'VXN' : undefined
  const exact = exactName ? volatilityRows.find(({ metric }) => metric === exactName) : undefined
  const proxy = volatilityRows.find(({ metric }) => metric === '20 日实现波动率')
  const fearGreed = details?.sentiment?.find(({ metric }) => metric === 'Fear & Greed')

  return (
    <section className="relationship-panel" aria-labelledby="relationship-title">
      <div className="section-heading relationship-heading">
        <div>
          <h2 id="relationship-title">{asset.id} · 证据关系图</h2>
          <p>从直接市场反应到外部确认，按分析顺序阅读当前六板块。</p>
        </div>
        <span>解释路径，不代表统计因果</span>
      </div>
      <div className="relationship-flow">
        {GROUPS.map((group, index) => (
          <div className="relationship-group" key={group.title}>
            <div className="relationship-group-title"><b>{index + 1}</b><strong>{group.title}</strong></div>
            <div className="relationship-votes">
              {group.sectors.map((sector) => {
                const vote = asset.votes.find((item) => item.sector === sector)
                return (
                  <div className={`relationship-vote is-${voteTone(vote)}`} key={sector}>
                    <span>{SECTOR_LABEL[sector]}</span>
                    <strong>{vote?.label ?? '暂无数据'}</strong>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="relationship-notes">
        <div>
          <span>波动率口径</span>
          <strong>{exactName ? (exact?.current && exact.current !== '不可用' ? `${exactName} ${exact.current}` : `${exactName} 精确指数不可用`) : '使用标的实现波动率'}</strong>
          {proxy && <small>当前代理：{proxy.metric} {proxy.current}，不等同于期权波动率指数。</small>}
        </div>
        <div>
          <span>情绪口径</span>
          <strong>Fear &amp; Greed {fearGreed?.current ?? '未接入'}</strong>
          <small>综合指标与价格、宽度、波动率和信用环境重叠，只作背景，不参与方向投票。</small>
        </div>
      </div>
    </section>
  )
}
