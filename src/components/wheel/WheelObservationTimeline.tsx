import type { WheelLegObservation } from '../../api/wheel.ts'

export function WheelObservationTimeline({ observations }: { readonly observations: readonly WheelLegObservation[] }) {
  const recent = [...observations].sort((left, right) => right.observedAt.localeCompare(left.observedAt)).slice(0, 7)
  return <section className="wheel-observation-timeline" aria-label="最近七条本地观察">
    <h3>最近 7 条观察</h3>
    {recent.length === 0 ? <p>暂无观察历史。</p> : <ol>{recent.map((observation) => <li key={observation.id} data-wheel-observation={observation.id}>
      <div><time dateTime={observation.observedAt}>{formatDate(observation.observedAt)}</time><strong>{money(observation.underlyingPriceCents)}</strong>{observation.dteRemaining !== undefined && <span>DTE {observation.dteRemaining}</span>}</div>
      {observation.note && <p>{observation.note}</p>}
    </li>)}</ol>}
  </section>
}

function money(value: number): string { return `$${(value / 100).toFixed(2)}` }
function formatDate(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN') }
