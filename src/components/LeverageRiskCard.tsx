import type { LeverageRiskCard as LeverageRiskCardData } from '../data/dashboard'

function formatOptionalPercent(value: number | undefined): string {
  if (value === undefined) return '不可用'
  return `${value >= 0 ? '+' : ''}${value}%`
}

function formatOptionalMultiple(value: number | undefined): string {
  if (value === undefined) return '不可用'
  return `${value}×`
}

export function LeverageRiskCard({ card }: { card: LeverageRiskCardData }) {
  const directionLabel = card.targetMultiple >= 0 ? `${card.targetMultiple}× 做多` : `${Math.abs(card.targetMultiple)}× 反向`

  return (
    <article className="leverage-card">
      <div className="leverage-card-head">
        <strong>{card.symbol}</strong>
        <span>{directionLabel}</span>
      </div>
      <div className="leverage-card-price">
        <strong>{card.price}</strong>
        <span className={`price-change price-${card.changeDirection}`}>{card.change}</span>
      </div>
      <dl className="leverage-card-metrics">
        <div><dt>相对成交量</dt><dd>{formatOptionalMultiple(card.relativeVolume)}</dd></div>
        <div><dt>较当日高点</dt><dd>{formatOptionalPercent(card.intradayDrawdown)}</dd></div>
        <div><dt>跟踪偏差</dt><dd>{formatOptionalPercent(card.trackingDeviationPct)}</dd></div>
      </dl>
      <p className="leverage-card-note">{card.riskNote}</p>
      <div className="leverage-card-updated">更新于 {card.updated} · 不计入 {card.underlying} 市场投票</div>
    </article>
  )
}
