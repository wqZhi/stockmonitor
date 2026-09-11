import type { WheelLegObservation } from '../../api/wheel.ts'

export function WheelObservationSummary({ observation }: { readonly observation?: WheelLegObservation }) {
  if (!observation) return <section className="wheel-observation-summary"><strong>最新观察</strong><span>还没有本地观察记录。</span></section>
  const pnl = observation.metrics.combinedUnrealizedPnlCents ?? observation.metrics.optionUnrealizedPnlCents
  return <section className="wheel-observation-summary" aria-label="最新本地观察估算">
    <header><strong>最新观察</strong><time dateTime={observation.observedAt}>{formatTime(observation.observedAt)}</time></header>
    <dl>
      <Metric label="标的现价" value={money(observation.underlyingPriceCents)} />
      <Metric label="未实现损益估算" value={pnl === null ? '暂不可估算' : signedMoney(pnl)} />
      <Metric label="目标进度" value={observation.metrics.targetProgressBps === null ? '暂不可估算' : `${(observation.metrics.targetProgressBps / 100).toFixed(2)}%`} />
      <Metric label="剩余 DTE" value={observation.dteRemaining === undefined ? '未知' : String(observation.dteRemaining)} />
    </dl>
    {observation.flags.length > 0 && <ul>{observation.flags.map((flag) => <li key={flag.code}><b>{flag.label}</b><span>{flag.detail}</span></li>)}</ul>}
    <small>以上为本地估算，不代表实时成交结果。</small>
  </section>
}

function Metric({ label, value }: { readonly label: string; readonly value: string }) { return <div><dt>{label}</dt><dd>{value}</dd></div> }
function money(value: number): string { return `$${(value / 100).toFixed(2)}` }
function signedMoney(value: number): string { return `${value > 0 ? '+' : ''}${money(value)}` }
function formatTime(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN') }
