import { useState } from 'react'

import type { SignalLogEntry } from '../../server/db/signal-log'
import type { CoreAssetId, SignalStage } from '../types'

interface SignalTimelineProps {
  entries?: readonly SignalLogEntry[]
}

const DIRECTION_LABEL: Record<SignalLogEntry['direction'], string> = {
  BUY: '买方',
  SELL: '卖方',
  NEUTRAL: '中性',
  CONFLICT: '分歧',
}

const STAGE_LABEL: Record<SignalLogEntry['stage'], string> = {
  NORMAL: '正常',
  WATCH: '观察',
  SETUP: 'Setup',
  CONFIRMED: '确认',
  INVALIDATED: '失效',
}

export function stateLabel(entry: Pick<SignalLogEntry, 'direction' | 'stage'>): string {
  return `${DIRECTION_LABEL[entry.direction]}·${STAGE_LABEL[entry.stage]}`
}

export function previousStateLabel(entries: readonly SignalLogEntry[], current: SignalLogEntry): string {
  const index = entries.findIndex((entry) => entry.id === current.id)
  const previous = entries.slice(index + 1).find((entry) => entry.asset === current.asset)
  return previous ? stateLabel(previous) : '前态未载入'
}

export interface TimelineFilter {
  asset: 'ALL' | CoreAssetId
  stage: 'ALL' | SignalStage
}

export function filterSignalEntries(entries: readonly SignalLogEntry[], filter: TimelineFilter): readonly SignalLogEntry[] {
  return entries.filter((entry) =>
    (filter.asset === 'ALL' || entry.asset === filter.asset)
    && (filter.stage === 'ALL' || entry.stage === filter.stage))
}

function formatOutcome(entry: SignalLogEntry): string {
  return (['1d', '3d', '5d'] as const)
    .map((horizon) => {
      const outcome = entry.outcomes[horizon]
      if (outcome.returnPct === undefined) return `${horizon} 待观察`
      const sign = outcome.returnPct >= 0 ? '+' : ''
      return `${horizon} ${sign}${outcome.returnPct}%`
    })
    .join(' · ')
}

function formatLoggedAt(timestamp: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

export function SignalTimeline({ entries }: SignalTimelineProps) {
  const realEntries = entries ?? []
  const hasRealData = realEntries.length > 0
  const [filter, setFilter] = useState<TimelineFilter>({ asset: 'ALL', stage: 'ALL' })
  const filteredEntries = filterSignalEntries(realEntries, filter)
  const visibleEntries = filteredEntries.slice(0, 20)

  return (
    <section className="timeline-panel" aria-labelledby="timeline-title">
      <div className="section-heading">
        <div><h2 id="timeline-title">信号时间线</h2><p>每次状态切换都会连同规则版本保存在本地 SQLite。</p></div>
        <span>{hasRealData ? `显示 ${visibleEntries.length} 条 · 已载入 ${realEntries.length} 条事件` : '尚无真实信号状态切换'}</span>
      </div>
      {hasRealData && <div className="timeline-filters" aria-label="筛选信号时间线">
        <div role="group" aria-label="按标的筛选">
          {(['ALL', 'SPY', 'QQQ', 'SMH'] as const).map((asset) => (
            <button type="button" key={asset} aria-pressed={filter.asset === asset} onClick={() => setFilter((current) => ({ ...current, asset }))}>
              {asset === 'ALL' ? '全部' : asset}
            </button>
          ))}
        </div>
        <div role="group" aria-label="按阶段筛选">
          {(['ALL', 'WATCH', 'SETUP', 'CONFIRMED', 'INVALIDATED'] as const).map((stage) => (
            <button type="button" key={stage} aria-pressed={filter.stage === stage} onClick={() => setFilter((current) => ({ ...current, stage }))}>
              {stage === 'ALL' ? '全部阶段' : STAGE_LABEL[stage]}
            </button>
          ))}
        </div>
      </div>}
      <div className="timeline-list">
        {hasRealData
          ? visibleEntries.length > 0 ? visibleEntries.map((entry) => (
              <article className="timeline-item" key={entry.id}>
                <time>{formatLoggedAt(entry.loggedAt)} ET</time>
                <strong>{entry.asset}</strong>
                <span className="timeline-transition">{previousStateLabel(realEntries, entry)} <b>→</b> {stateLabel(entry)}</span>
                <p>买 {entry.buyEvidence} · 卖 {entry.sellEvidence} · {formatOutcome(entry)}</p>
                <code>{entry.ruleVersion}</code>
              </article>
            )) : <p className="timeline-empty">当前筛选条件下暂无信号状态切换。</p>
          : <p className="timeline-empty">系统只会在真实规则状态发生变化后记录事件。</p>}
      </div>
    </section>
  )
}
