import { Fragment, useEffect, useRef, useState } from 'react'

import { sectors, type AssetSnapshot } from '../data/dashboard'
import type { QuickViewCopy } from '../data/quickDashboard'
import type { SignalLogEntry } from '../../server/db/signal-log'
import type { MarketVerdict } from '../../server/market/market-verdict'
import type { PriceLevel } from '../../server/market/price-levels'
import { DIRECTION_SECTORS, summarizeAsset } from '../lib/advanced-summary'
import { deriveSignal } from '../lib/signal'
import { topFactors } from '../lib/quick-factors'
import { previousStateLabel, stateLabel } from './SignalTimeline'
import type { CoreAssetId } from '../types'

/** Only the closing price is needed; accepts any richer point the chart API returns. */
export interface SparkPoint {
  close: number
}

export interface QuickDashboardMeta {
  generatedAt?: string
  marketSession?: string
  ruleVersion?: string
  source?: string
  status?: 'live' | 'partial'
}

interface QuickDashboardProps {
  selectedAsset: CoreAssetId
  onSelectAsset: (asset: CoreAssetId) => void
  assets: readonly AssetSnapshot[]
  quickViews: Partial<Record<CoreAssetId, QuickViewCopy>>
  marketVerdict?: MarketVerdict
  sparklines?: Partial<Record<CoreAssetId, readonly SparkPoint[]>>
  changes?: readonly SignalLogEntry[]
  meta?: QuickDashboardMeta
  /** Non-core watchlist symbols; the three core assets need no picker, they are all on screen. */
  extraSymbols?: readonly string[]
  onSelectSymbol?: (symbol: string) => void
  onOpenWatchlist?: () => void
  onOpenFullAnalysis?: () => void
  onOpenHistory?: () => void
}

interface QuickDashboardDetailProps {
  asset: AssetSnapshot
  quickView: QuickViewCopy
  onClose: () => void
}

function metricState(direction: string, strength: string) {
  if (direction === 'BUY') return { label: '买方·已触发', tone: 'triggered', impact: '对结论 +1' }
  if (direction === 'SELL') return { label: '卖方·已触发', tone: 'sell', impact: '对结论 −1' }
  if (strength === 'WATCH') return { label: '中性·观察', tone: 'near', impact: '接近阈值，暂不计票' }
  return { label: '中性·未触发', tone: 'normal', impact: '不计入方向判断' }
}

function conclusionStatus(asset: AssetSnapshot) {
  if (asset.stage === 'INVALIDATED') return { tone: 'invalidated', icon: '×', label: '已失效' }
  if (asset.stage === 'CONFIRMED') {
    return asset.direction === 'SELL'
      ? { tone: 'sell', icon: '↓', label: '卖方确认' }
      : { tone: 'confirmed', icon: '↑', label: '买方确认' }
  }
  if (asset.direction === 'CONFLICT') return { tone: 'conflict', icon: '↔', label: '方向分歧' }
  if (asset.stage === 'SETUP') {
    return asset.direction === 'SELL'
      ? { tone: 'sell', icon: '↓', label: '卖方形成' }
      : { tone: 'setup', icon: '!', label: '机会形成' }
  }
  if (asset.stage === 'WATCH') {
    return asset.direction === 'SELL'
      ? { tone: 'sell', icon: '↓', label: '卖方观察' }
      : { tone: 'watch', icon: '◐', label: '观察' }
  }
  return { tone: 'normal', icon: '○', label: '正常' }
}

/** How far along the path to a decision each state sits. NORMAL is "nothing to see". */
const STAGE_ATTENTION: Readonly<Record<string, number>> = {
  NORMAL: 0, WATCH: 1, SETUP: 3, CONFIRMED: 4, INVALIDATED: 4,
}

/**
 * The one card worth reading first — the furthest-along state, then the widest evidence
 * lead. Returns undefined on a tie or when nothing is past NORMAL, so the badge never
 * manufactures a standout on a quiet day.
 */
function focusAsset(assets: readonly AssetSnapshot[]): CoreAssetId | undefined {
  const scored = assets.map((asset) => {
    const signal = deriveSignal(asset.votes)
    const lead = Math.abs(signal.buyEvidence - signal.sellEvidence)
    return { id: asset.id, score: (STAGE_ATTENTION[asset.stage] ?? 0) * 10 + lead }
  })
  const best = Math.max(0, ...scored.map(({ score }) => score))
  if (best === 0) return undefined
  const leaders = scored.filter(({ score }) => score === best)
  return leaders.length === 1 ? leaders[0].id : undefined
}

function evidenceBreakdown(asset: AssetSnapshot) {
  const signal = deriveSignal(asset.votes)
  // Four sectors cast a direction vote; volatility and sentiment never do. Counting all six
  // filed those two as "neutral evidence" and put a 6 here against 全面分析's "3 / 4".
  const total = DIRECTION_SECTORS.length
  const neutralEvidence = Math.max(0, total - signal.buyEvidence - signal.sellEvidence)
  return {
    buy: signal.buyEvidence,
    sell: signal.sellEvidence,
    neutral: neutralEvidence,
    active: signal.buyEvidence + signal.sellEvidence,
    total,
  }
}

function evidenceComposition(asset: AssetSnapshot) {
  const breakdown = evidenceBreakdown(asset)
  return `买方 ${breakdown.buy} · 卖方 ${breakdown.sell} · 中性 ${breakdown.neutral}`
}

/**
 * Reads the leading side the same way 全面分析 does. Treating any buy+sell pair as a
 * stand-off printed "多空抵消，暂不行动" under a card headed 「进入买方观察区」 whenever
 * one side was actually ahead — the two pages described the same asset differently.
 */
function decisionReadout(asset: AssetSnapshot, quickView: QuickViewCopy) {
  const { lead } = summarizeAsset(asset)
  if (lead !== 'BUY' && lead !== 'SELL') return '多空抵消，暂不行动'
  const sell = lead === 'SELL'
  if (asset.stage === 'SETUP') return sell ? '卖方信号占优，等待确认' : '买方信号占优，等待确认'
  if (asset.stage === 'WATCH') return sell ? '卖方证据尚不足，继续观察' : '买方证据尚不足，继续观察'
  if (asset.stage === 'CONFIRMED') return sell ? '卖方条件已经确认' : '买方条件已经确认'
  if (asset.stage === 'INVALIDATED') return '此前判断已经失效'
  return quickView.stage.replace('Setup', '机会形成')
}

function dataFreshness(asset: AssetSnapshot) {
  if (asset.updated === '静态') return `静态演示数据 · ${asset.source}`
  return `${asset.updated} 更新 · ${asset.source}`
}

export const quickDetailFocusableSelector = [
  'button:not(:disabled)',
  '[href]',
  'summary',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function focusableElements(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(quickDetailFocusableSelector))
}

export function QuickDashboardDetail({ asset, quickView, onClose }: QuickDashboardDetailProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const status = conclusionStatus(asset)
  const evidence = evidenceBreakdown(asset)
  const metricCards = quickView.metrics.map((metric, index) => {
    const vote = asset.votes.find((item) => item.sector === metric.sector)
    const sector = sectors.find((item) => item.id === metric.sector)
    const state = metricState(vote?.direction ?? 'NEUTRAL', vote?.strength ?? 'NORMAL')
    return { metric, index, vote, sector, state }
  })
  const activeMetrics = metricCards.filter((item) => item.vote?.direction === 'BUY' || item.vote?.direction === 'SELL')
    .sort((left, right) => {
      const priority = { SELL: 0, BUY: 1 } as const
      const leftDirection = left.vote?.direction === 'SELL' ? 'SELL' : 'BUY'
      const rightDirection = right.vote?.direction === 'SELL' ? 'SELL' : 'BUY'
      return priority[leftDirection] - priority[rightDirection]
    })
  const backgroundMetrics = metricCards.filter((item) => item.vote?.direction !== 'BUY' && item.vote?.direction !== 'SELL')

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      previousFocusRef.current?.focus()
    }
  }, [])

  const renderMetricCard = ({ metric, index, sector, state }: (typeof metricCards)[number]) => (
    <article className={`quick-signal-tile is-${state.tone}`} key={metric.sector}>
      <div className="quick-tile-top">
        <span className="quick-tile-number">{index + 1}</span>
        <strong>{sector?.label}</strong>
        <span className="quick-tile-state">{state.label}</span>
      </div>
      <div className="quick-tile-detail-grid">
        <div>
          <span>当前值</span>
          <strong className="quick-tile-value">{metric.value}</strong>
        </div>
        <div>
          <span>参考条件</span>
          <strong className="quick-tile-threshold">{metric.threshold}</strong>
        </div>
      </div>
      <div className="quick-tile-impact">{state.impact}</div>
    </article>
  )

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !dialogRef.current) return
    const focusable = focusableElements(dialogRef.current)
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first || !last) {
      event.preventDefault()
      dialogRef.current.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="quick-detail-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className={`quick-detail-dialog quick-tone-${status.tone}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`quick-detail-title-${asset.id}`}
        aria-describedby={`quick-detail-description-${asset.id}`}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <header className="quick-detail-header">
          <div>
            <span className="eyebrow">{asset.id} · {asset.name}</span>
            <h2 id={`quick-detail-title-${asset.id}`}>{quickView.headline}</h2>
            <p id={`quick-detail-description-${asset.id}`}>{evidenceComposition(asset)}。{decisionReadout(asset, quickView)}</p>
            <span className="quick-detail-freshness">{dataFreshness(asset)}</span>
          </div>
          <div className="quick-detail-header-actions">
            <span className="quick-status-badge"><span aria-hidden="true">{status.icon}</span>{status.label}</span>
            <button type="button" className="quick-detail-close" aria-label={`关闭 ${asset.id} 详细数据`} onClick={onClose}>×</button>
          </div>
        </header>

        <div className="quick-detail-decision">
          <div><span>当前动作</span><strong>{quickView.action}</strong></div>
          <div><span>证据构成</span><strong>{evidenceComposition(asset)}</strong></div>
          <div><span>失效条件</span><strong>{quickView.invalidation.join(' · ')}</strong></div>
        </div>

        <details className="quick-detail-method">
          <summary>数据与计算说明</summary>
          <p>{quickView.explanation}</p>
        </details>

        <section className="quick-detail-signals" aria-labelledby={`quick-signals-title-${asset.id}`}>
          {/* Counts come from the lists they label: `evidence` is scoped to the four voting
              sectors, while these tiles also cover the two that never vote. */}
          <h3 id={`quick-signals-title-${asset.id}`}>参与本次判断：{activeMetrics.length} 项</h3>
          <div className="quick-tiles">
            {activeMetrics.map(renderMetricCard)}
          </div>
          <h3 className="quick-background-title">背景指标：{backgroundMetrics.length} 项</h3>
          <div className="quick-tiles quick-tiles-background">
            {backgroundMetrics.map(renderMetricCard)}
          </div>
        </section>
      </div>
    </div>
  )
}

const EASTERN_TIME = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false,
})
const EASTERN_DATE = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'America/New_York', month: '2-digit', day: '2-digit',
})

function easternDay(timestamp: string): string {
  return EASTERN_DATE.format(new Date(timestamp))
}

/**
 * Whether a level sits inside the range the asset has actually traded this month. The
 * pivot is picked by touch count, so the strongest one can be 17% away — a true number
 * that reads as decision-relevant when it is not. The bound comes from the asset's own
 * recent closes rather than an invented percentage.
 */
function withinRecentRange(level: PriceLevel, points: readonly SparkPoint[]): boolean | undefined {
  const closes = points.map((point) => point.close).filter((close) => Number.isFinite(close))
  if (closes.length < 2) return undefined
  return level.price >= Math.min(...closes) && level.price <= Math.max(...closes)
}

/** Renders "未提供" rather than a placeholder number when history cannot support a level. */
function levelText(level: PriceLevel | undefined, points: readonly SparkPoint[] = []): {
  value: string
  distance?: string
  note: string
  reachable?: boolean
} {
  if (!level) return { value: '未提供', note: '近一年日线中没有该侧的摆动枢轴' }
  const reachable = withinRecentRange(level, points)
  const distancePct = (level.distancePct * 100).toFixed(1)
  return {
    value: `${level.price.toFixed(2)} 附近`,
    // Shown inline, not just in the tooltip: the strongest level can sit far from spot,
    // and a bare price would read as "nearby" when it is not.
    distance: `${level.distancePct > 0 ? '+' : ''}${distancePct}%`,
    note: `${level.touches} 次触及 · 最近 ${easternDay(level.lastTouchedAt)} · 距现价 ${distancePct}%`
      + (reachable === false ? ' · 超出近一月价格区间，不是当前决策位' : ''),
    ...(reachable === undefined ? {} : { reachable }),
  }
}

/** Percentage change from the first close, so three assets can share one vertical scale. */
function percentSeries(points: readonly SparkPoint[]): readonly number[] {
  const closes = points.map((point) => point.close).filter((close) => Number.isFinite(close))
  const base = closes[0]
  if (base === undefined || base === 0) return []
  return closes.map((close) => ((close / base) - 1) * 100)
}

/**
 * How much ground the card's own line covers. One shared scale across the three cards was
 * the other option, but SMH's range flattened SPY and QQQ into straight lines: it fixed a
 * comparison nobody makes at the cost of the reading everybody does. Naming each card's
 * amplitude keeps all three shapes readable and still says the scales differ.
 */
function sparkAmplitude(points: readonly SparkPoint[]): number | undefined {
  const series = percentSeries(points)
  if (series.length < 2) return undefined
  return Math.max(...series) - Math.min(...series)
}

function Sparkline({ points, tone }: { points: readonly SparkPoint[]; tone: 'up' | 'down' }) {
  const closes = percentSeries(points)
  if (closes.length < 2) return <div className="quick-spark quick-spark-empty" aria-hidden="true" />
  const min = Math.min(...closes)
  const span = (Math.max(...closes) - min) || 1
  const step = 100 / (closes.length - 1)
  const line = closes
    .map((close, index) => `${(index * step).toFixed(2)},${(29 - ((close - min) / span) * 26).toFixed(2)}`)
    .join(' ')
  return (
    <svg className={`quick-spark quick-spark-${tone}`} viewBox="0 0 100 32" preserveAspectRatio="none" role="presentation" aria-hidden="true">
      <polygon points={`0,32 ${line} 100,32`} />
      <polyline points={line} />
    </svg>
  )
}

/** Matches the three slots 今天最重要的因素 gets, so the two columns end together. */
const QUICK_CHANGE_LIMIT = 3

/** `v0.4-mvp~5741c878` → `v0.4`; the full string stays in the row's tooltip. */
function shortRuleVersion(ruleVersion: string): string {
  return ruleVersion.split('-')[0]
}

function QuickChangeList({ entries, onOpenHistory }: { entries: readonly SignalLogEntry[]; onOpenHistory?: () => void }) {
  const latest = entries[0]
  const today = latest ? easternDay(latest.loggedAt) : undefined
  const todayEntries = today === undefined ? [] : entries.filter((entry) => easternDay(entry.loggedAt) === today)
  const isToday = latest !== undefined && easternDay(new Date().toISOString()) === today
  // A log will always outrun a curated top-3, so it gets the same ceiling; letting it run
  // to six left the left-hand column ending 300px short of this one.
  const visible = todayEntries.slice(0, QUICK_CHANGE_LIMIT)
  const hidden = todayEntries.length - visible.length

  return (
    <section className="quick-panel" aria-labelledby="quick-changes-title">
      <div className="quick-panel-heading">
        {/* Without the date "23:10" could be yesterday or last month. */}
        <h2 id="quick-changes-title">{isToday ? '今日变化' : `最近变化 · ${today}`}</h2>
        {onOpenHistory && (
          <button type="button" className="quick-panel-link" onClick={onOpenHistory}>
            {hidden > 0 ? `还有 ${hidden} 条 · 查看全部 →` : '查看历史记录 →'}
          </button>
        )}
      </div>
      {visible.length === 0
        ? <p className="quick-empty">尚无规则状态变化。系统只在状态真正切换时记录，不记录每次轮询。</p>
        : <ol className="quick-changes">
            {visible.map((entry, index) => (
              <Fragment key={entry.id}>
                {/* Entries either side of this line came from different rules and are not
                    comparable — hiding the version would read as one continuous history. */}
                {index > 0 && entry.ruleVersion !== visible[index - 1].ruleVersion && (
                  <li className="quick-change-boundary" aria-hidden="true">
                    <span>以下为 {shortRuleVersion(entry.ruleVersion)} 规则，与上方不可直接比较</span>
                  </li>
                )}
                <li>
                  <time dateTime={entry.loggedAt}>{EASTERN_TIME.format(new Date(entry.loggedAt))}</time>
                  <div>
                    <strong>{entry.asset}：{previousStateLabel(entries, entry)} → {stateLabel(entry)}</strong>
                    <p title={`规则 ${entry.ruleVersion}`}>
                      买方 {entry.buyEvidence} · 卖方 {entry.sellEvidence} · 规则 {shortRuleVersion(entry.ruleVersion)}
                    </p>
                  </div>
                </li>
              </Fragment>
            ))}
          </ol>}
    </section>
  )
}

export function QuickDashboard({
  selectedAsset,
  onSelectAsset,
  assets,
  quickViews,
  marketVerdict,
  sparklines,
  changes,
  meta,
  extraSymbols,
  onSelectSymbol,
  onOpenWatchlist,
  onOpenFullAnalysis,
  onOpenHistory,
}: QuickDashboardProps) {
  const [detailAssetId, setDetailAssetId] = useState<CoreAssetId | null>(null)
  const detailAsset = detailAssetId ? assets.find((asset) => asset.id === detailAssetId) : undefined
  const detailQuickView = detailAsset ? quickViews[detailAsset.id] : undefined
  const factors = topFactors(assets)
  const focus = focusAsset(assets)

  const openDetail = (assetId: CoreAssetId) => {
    onSelectAsset(assetId)
    setDetailAssetId(assetId)
  }

  return (
    <div className="quick-dashboard">
      {/* Two headlines side by side left the reader to join them up; the connector says the
          right-hand panel follows from the left one, without restating either claim. */}
      <section className="quick-verdict" aria-labelledby="quick-verdict-title">
        <div className="quick-verdict-main">
          <h1 id="quick-verdict-title">今日市场</h1>
          {marketVerdict
            ? <><strong>{marketVerdict.headline}</strong><p>{marketVerdict.detail}</p></>
            : <><strong>市场结论不可用</strong><p>三个市场级板块没有可用读数，本页不提供市场级判断。</p></>}
        </div>
        <div className="quick-verdict-discipline">
          <span className="quick-verdict-because" aria-hidden="true">所以</span>
          <h2>今日行动</h2>
          {marketVerdict
            ? <><strong>{marketVerdict.discipline}</strong><p>{marketVerdict.disciplineDetail}</p></>
            : <><strong>维持既定计划</strong><p>结论不可用时不改变计划。本页仅供研究，不构成交易依据。</p></>}
        </div>
      </section>

      {/* No core-asset tabs: all three cards are on screen, so picking one only moved a ring.
          Watchlist symbols still need a way in, so they ride the source line rather than
          claiming a row of their own. */}
      <div className="quick-asset-bar">
        <div className="quick-watchlist-inline">
          {extraSymbols?.map((symbol) => (
            <button type="button" key={symbol} onClick={() => onSelectSymbol?.(symbol)}>{symbol}</button>
          ))}
          {onOpenWatchlist && <button type="button" className="quick-asset-add" onClick={onOpenWatchlist}>+ 自选</button>}
        </div>
        <span className="quick-asset-source">
          {`数据来源：${meta?.source ?? assets[0]?.source ?? '等待真实行情'}${meta?.generatedAt ? ` · 美东时间 ${easternDay(meta.generatedAt)} ${EASTERN_TIME.format(new Date(meta.generatedAt))}` : ''}`}
        </span>
      </div>

      <div className="quick-card-grid">
        {assets.map((asset) => {
          const quickView = quickViews[asset.id]
          const status = conclusionStatus(asset)
          const canOpenDetail = quickView !== undefined
          const spark = sparklines?.[asset.id] ?? []
          const amplitude = sparkAmplitude(spark)
          const support = levelText(asset.levels?.support, spark)
          const resistance = levelText(asset.levels?.resistance, spark)
          return (
            <button
              type="button"
              key={asset.id}
              className={`quick-card quick-tone-${status.tone} ${asset.id === selectedAsset ? 'is-current' : ''} ${canOpenDetail ? '' : 'is-unavailable'}`}
              aria-label={canOpenDetail ? `查看 ${asset.id} 详细证据` : `${asset.id} 详细数据暂不可用`}
              aria-haspopup={canOpenDetail ? 'dialog' : undefined}
              disabled={!canOpenDetail}
              onClick={() => canOpenDetail && openDetail(asset.id)}
            >
              <span className="quick-card-head">
                <span className="quick-card-id">
                  <strong>{asset.id}</strong>
                  <small>{asset.name}</small>
                  {/* Attention, never a recommendation — it says which card changed, not what to do. */}
                  {focus === asset.id && <b className="quick-focus-badge">今日关注</b>}
                </span>
                <span className="quick-card-price">
                  <strong>{asset.price}</strong>
                  <small className={`quick-change-${asset.changeDirection}`}>{asset.change}</small>
                </span>
              </span>
              <span className="quick-spark-row">
                <Sparkline points={spark} tone={asset.changeDirection} />
                <small className="quick-spark-label">
                  {amplitude === undefined ? '近 1 月' : `近 1 月 · 本图振幅 ${amplitude.toFixed(1)}%`}
                </small>
              </span>
              <span className="quick-card-rows">
                <span className="quick-card-row quick-card-verdict-row">
                  <small>当前判断</small>
                  <span className="quick-card-verdict">
                    {/* Icon + label keep the state readable without relying on colour alone. */}
                    <span className="quick-status-badge"><span aria-hidden="true">{status.icon}</span>{status.label}</span>
                    <strong className={`quick-text-${status.tone}`}>{quickView?.headline ?? '结论暂不可用'}</strong>
                    {quickView && <em>{decisionReadout(asset, quickView)}</em>}
                  </span>
                </span>
                <span className="quick-card-row">
                  <small>当前动作</small><strong>{quickView?.action ?? '等待数据恢复'}</strong>
                </span>
                <span className={`quick-card-row ${support.reachable === false ? 'is-out-of-reach' : ''}`} title={support.note}>
                  <small>最强支撑</small>
                  <strong>{support.value}{support.distance && <em> {support.distance}</em>}</strong>
                </span>
                <span className={`quick-card-row ${resistance.reachable === false ? 'is-out-of-reach' : ''}`} title={resistance.note}>
                  <small>主要阻力</small>
                  <strong>{resistance.value}{resistance.distance && <em> {resistance.distance}</em>}</strong>
                </span>
                <span className="quick-card-row quick-card-evidence">
                  <small>证据构成</small>
                  <strong>{evidenceComposition(asset)}</strong>
                  {canOpenDetail && <span className="quick-card-chevron" aria-hidden="true">›</span>}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="quick-lower-grid">
        <section className="quick-panel" aria-labelledby="quick-factors-title">
          <div className="quick-panel-heading">
            <h2 id="quick-factors-title">今天最重要的{factors.length > 0 ? `${factors.length} 个` : ''}因素</h2>
            {onOpenFullAnalysis && <button type="button" className="quick-panel-link" onClick={onOpenFullAnalysis}>查看完整分析 →</button>}
          </div>
          {factors.length === 0
            ? <p className="quick-empty">今天没有任何板块触发或接近阈值。</p>
            : <ol className="quick-factors">
                {factors.map((factor, index) => (
                  <li key={factor.id} className={`quick-factor-${factor.tone}`}>
                    <span className="quick-factor-index">{String(index + 1).padStart(2, '0')}</span>
                    <div>
                      <strong>{factor.title}{!factor.counted && <em> · 不计票</em>}</strong>
                      <p>{factor.detail}</p>
                    </div>
                  </li>
                ))}
              </ol>}
        </section>
        <QuickChangeList entries={changes ?? []} onOpenHistory={onOpenHistory} />
      </div>

      <footer className="quick-status-bar">
        <span className={`quick-status-dot quick-status-${meta?.status ?? 'live'}`} aria-hidden="true" />
        <strong>系统状态</strong>
        <span>{meta?.status === 'partial' ? '部分数据降级' : '运行正常'}</span>
        <span>规则版本 <code>{meta?.ruleVersion ?? '未载入'}</code></span>
        <span>最后更新 {meta?.generatedAt ? `${easternDay(meta.generatedAt)} ${EASTERN_TIME.format(new Date(meta.generatedAt))}（美东）` : '等待真实行情'}</span>
        <span className="quick-status-note">阈值仍在前向验证阶段，本页仅供研究，不作为交易依据。</span>
      </footer>

      {detailAsset && detailQuickView && (
        <QuickDashboardDetail
          asset={detailAsset}
          quickView={detailQuickView}
          onClose={() => setDetailAssetId(null)}
        />
      )}
    </div>
  )
}
