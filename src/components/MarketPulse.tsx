import type { PulseMetric } from '../data/dashboard'
import { ArrowIcon } from './Icons'

export function MarketPulse({ metrics }: { metrics: readonly PulseMetric[] }) {
  const frequencyLabel = { DEMO: '演示', EOD: '日频', DELAYED: '延迟', CONTEXT: '背景' } as const
  return (
    <section className="pulse-band" aria-labelledby="pulse-title">
      <div className="pulse-heading">
        <h2 id="pulse-title">市场脉搏</h2>
        <span>跨市场环境</span>
      </div>
      <div className="pulse-list">
        {metrics.map((metric) => (
          <article className="pulse-metric" key={metric.label}>
            <div className="pulse-topline">
              <span>{metric.label}</span>
              <span className={`frequency frequency-${metric.frequency.toLowerCase()}`}>{frequencyLabel[metric.frequency]}</span>
            </div>
            <strong>{metric.value}</strong>
            <span className={`metric-change metric-${metric.movement}`}>
              {metric.movement !== 'neutral' && <ArrowIcon direction={metric.movement} />}
              {metric.change}
            </span>
            {metric.context && <small className="pulse-context">{metric.context}</small>}
          </article>
        ))}
      </div>
    </section>
  )
}
