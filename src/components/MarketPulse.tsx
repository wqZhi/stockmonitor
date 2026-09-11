import type { PulseMetric } from '../data/dashboard'
import { ArrowIcon } from './Icons'

export function MarketPulse({ metrics, variant = 'band' }: { metrics: readonly PulseMetric[]; variant?: 'band' | 'grid' }) {
  const frequencyLabel = { DEMO: '演示', EOD: '日频', DELAYED: '延迟', CONTEXT: '背景' } as const
  return (
    <section className={`pulse-band pulse-${variant}`} aria-labelledby="pulse-title">
      <div className="pulse-heading">
        <h2 id="pulse-title">市场环境脉搏</h2>
        <span>部分用于方向判断，部分为背景参考</span>
      </div>
      <div className="pulse-list">
        {metrics.map((metric) => (
          <article className="pulse-metric" key={metric.label}>
            <div className="pulse-topline">
              <span>{metric.label}</span>
              <span className={`frequency frequency-${metric.frequency.toLowerCase()}`}>{frequencyLabel[metric.frequency]}</span>
              {/* Whether the reading can move the conclusion at all — volatility, rates and sentiment cannot. */}
              <span className={`adv-role adv-role-${(metric.role ?? 'CONTEXT').toLowerCase()}`}>
                {metric.role === 'DIRECTION' ? '方向证据' : '背景参考'}
              </span>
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
