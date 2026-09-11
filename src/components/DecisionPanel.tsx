import type { AssetSnapshot, LeverageRiskCard as LeverageRiskCardData } from '../data/dashboard'
import type { QuickViewCopy } from '../data/quickDashboard'
import { CheckIcon, DotIcon } from './Icons'
import { LeverageRiskCard } from './LeverageRiskCard'
import { DirectionStage } from './SignalLabels'

interface DecisionPanelProps {
  asset: AssetSnapshot
  liveCopy?: QuickViewCopy
  leverageCards?: readonly LeverageRiskCardData[]
}

const decisionCopy = {
  SPY: {
    since: '始于 09:18 ET',
    summary: 'SPY 面临短期压力，但买卖证据彼此冲突。系统因此暂不输出方向判断。',
    met: ['检测到短期价格压力', '市场宽度出现分化'],
    missing: ['形成清晰的板块多数票', '重新站稳或向下跌破的确认'],
    invalidation: ['核心数据过期', '方向持续分歧'],
  },
  QQQ: {
    since: '始于 09:42 ET',
    summary: 'QQQ 出现超卖价格压力与偏高波动率，但仍需持续站回 VWAP 才能确认方向。',
    met: ['价格压力进入极端区', '波动率历史分位偏高', '市场宽度代理恶化'],
    missing: ['价格重新站上 VWAP', '波动率从高位回落'],
    invalidation: ['卖方板块增加至三个', '核心数据过期'],
  },
  SMH: {
    since: '始于 09:31 ET',
    summary: 'SMH 回撤仍然受控，但芯片参与度偏弱。目前只是买方观察，不是已确认反转。',
    met: ['回撤仍然受控', '芯片参与度走弱'],
    missing: ['价格重新站上 VWAP', '半导体相对强度改善'],
    invalidation: ['价格跌破近期低点', '核心数据过期'],
  },
} as const

export function DecisionPanel({ asset, liveCopy, leverageCards }: DecisionPanelProps) {
  const hasExecutionTools = asset.id === 'QQQ' || asset.id === 'SMH'
  const fallbackCopy = decisionCopy[asset.id]
  const copy = liveCopy ? {
    since: `更新于 ${asset.updated}`,
    summary: liveCopy.explanation,
    met: liveCopy.met,
    missing: liveCopy.missing,
    invalidation: liveCopy.invalidation,
  } : fallbackCopy
  const confirmedLabel = asset.direction === 'SELL' ? '卖方确认' : asset.direction === 'BUY' ? '买方确认' : '方向确认'
  const rail = asset.stage === 'INVALIDATED'
    ? ([['INVALIDATED', '已失效', '确认条件失效或反方向证据增强']] as const)
    : ([
        ['NORMAL', '正常', '暂无优势'],
        ['WATCH', '观察', '监测条件变化'],
        ['SETUP', 'Setup', '条件正在聚合'],
        ['CONFIRMED', confirmedLabel, '独立条件确认'],
      ] as const)

  return (
    <aside className="decision-panel" aria-labelledby="decision-title">
      <div className="decision-heading">
        <div>
          <p>决策结论</p>
          <h2 id="decision-title">{asset.id} <DirectionStage direction={asset.direction} stage={asset.stage} /></h2>
        </div>
        <span className="signal-start">{copy.since}</span>
      </div>
      <p className="decision-summary">{copy.summary}</p>
      <div className="decision-body">
        <div className="signal-rail" aria-label="信号阶段">
          <h3>信号阶段</h3>
          {rail.map(([stage, label, note]) => {
            const active = stage === asset.stage
            return (
              <div className={`rail-step ${active ? 'is-current' : ''} rail-${stage.toLowerCase()}`} key={stage}>
                <span className="rail-node" />
                <div><strong>{label}</strong><small>{note}</small></div>
              </div>
            )
          })}
        </div>
        <div className="conditions">
          <ConditionGroup title="已满足" state="met" items={copy.met} />
          <ConditionGroup title="尚缺" state="missing" items={copy.missing} />
          <ConditionGroup title="失效条件" state="invalid" items={copy.invalidation} />
        </div>
      </div>
      {hasExecutionTools && (
        <div className="execution-lens">
          <span>执行工具</span>
          <p className="execution-lens-note">始终先看底层 {asset.id} 的信号。杠杆 ETF 的波动与隔夜损耗风险不计入市场投票，价差数据暂无法获取。</p>
          {leverageCards && leverageCards.length > 0 ? (
            <div className="leverage-card-grid">
              {leverageCards.map((card) => <LeverageRiskCard key={card.symbol} card={card} />)}
            </div>
          ) : (
            <p className="settings-note">执行工具数据正在加载。</p>
          )}
        </div>
      )}
    </aside>
  )
}

function ConditionGroup({ title, state, items }: { title: string; state: 'met' | 'missing' | 'invalid'; items: readonly string[] }) {
  return (
    <section className={`condition-group condition-${state}`}>
      <h3>{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item}>
            <span className="condition-icon">{state === 'met' ? <CheckIcon /> : <DotIcon />}</span>
            {item}
          </li>
        ))}
      </ul>
    </section>
  )
}
