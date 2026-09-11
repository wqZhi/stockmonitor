import type { PulseMetric } from '../data/dashboard'
import { ArrowIcon } from './Icons'

const FREQUENCY_LABEL = { DEMO: '演示', EOD: '日频', DELAYED: '延迟', CONTEXT: '背景' } as const

/**
 * Grouped so the reader knows why a reading is on the page before reading its value.
 * Only the first group can move a vote; the other two exist to explain the conclusion.
 */
const ROLE_GROUPS = [
  { role: 'DIRECTION', title: '方向 / 风险资产', note: '进入宽度与跨资产投票' },
  { role: 'RISK', title: '风险背景', note: '不参与投票' },
  { role: 'MACRO', title: '宏观背景', note: '不参与投票' },
] as const

export function MarketPulse({ metrics }: { metrics: readonly PulseMetric[] }) {
  return (
    <section className="pulse-band" aria-labelledby="pulse-title">
      <div className="pulse-heading">
        <h2 id="pulse-title">市场环境脉搏</h2>
        <span>只有「方向 / 风险资产」一组进入投票，其余是解释背景</span>
      </div>
      <div className="pulse-groups">
        {ROLE_GROUPS.map((group) => {
          const rows = metrics.filter((metric) => (metric.role ?? 'MACRO') === group.role)
          if (rows.length === 0) return null
          return (
            <div className="pulse-group" key={group.role}>
              <h3>{group.title}<span>{group.note}</span></h3>
              <div className="pulse-list">
                {rows.map((metric) => (
                  <article className="pulse-metric" key={metric.label}>
                    <div className="pulse-topline">
                      <span>{metric.label}</span>
                      <span className={`frequency frequency-${metric.frequency.toLowerCase()}`}>{FREQUENCY_LABEL[metric.frequency]}</span>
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
            </div>
          )
        })}
      </div>
    </section>
  )
}
