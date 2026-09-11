import { useEffect, useRef, useState } from 'react'

import { sectors, type AssetSnapshot } from '../data/dashboard'
import type { QuickViewCopy } from '../data/quickDashboard'
import { deriveSignal } from '../lib/signal'
import type { CoreAssetId } from '../types'

interface QuickDashboardProps {
  selectedAsset: CoreAssetId
  onSelectAsset: (asset: CoreAssetId) => void
  assets: readonly AssetSnapshot[]
  quickViews: Partial<Record<CoreAssetId, QuickViewCopy>>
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

function evidenceBreakdown(asset: AssetSnapshot) {
  const signal = deriveSignal(asset.votes)
  const total = sectors.length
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

function decisionReadout(asset: AssetSnapshot, quickView: QuickViewCopy) {
  const breakdown = evidenceBreakdown(asset)
  if (asset.direction === 'CONFLICT' || (breakdown.buy > 0 && breakdown.sell > 0)) {
    return '多空抵消，暂不行动'
  }
  if (asset.stage === 'SETUP') return asset.direction === 'SELL' ? '卖方信号占优，等待确认' : '买方信号占优，等待确认'
  if (asset.stage === 'WATCH') return asset.direction === 'SELL' ? '卖方证据尚不足，继续观察' : '买方证据尚不足，继续观察'
  if (asset.stage === 'CONFIRMED') return asset.direction === 'SELL' ? '卖方条件已经确认' : '买方条件已经确认'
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
          <h3 id={`quick-signals-title-${asset.id}`}>参与本次判断：{evidence.active} 项</h3>
          <div className="quick-tiles">
            {activeMetrics.map(renderMetricCard)}
          </div>
          <h3 className="quick-background-title">背景指标：{evidence.neutral} 项</h3>
          <div className="quick-tiles quick-tiles-background">
            {backgroundMetrics.map(renderMetricCard)}
          </div>
        </section>
      </div>
    </div>
  )
}

export function QuickDashboard({ selectedAsset, onSelectAsset, assets, quickViews }: QuickDashboardProps) {
  const [detailAssetId, setDetailAssetId] = useState<CoreAssetId | null>(null)
  const detailAsset = detailAssetId ? assets.find((asset) => asset.id === detailAssetId) : undefined
  const detailQuickView = detailAsset ? quickViews[detailAsset.id] : undefined
  const opportunityCount = assets.filter((asset) => asset.stage === 'SETUP').length

  const openDetail = (assetId: CoreAssetId) => {
    onSelectAsset(assetId)
    setDetailAssetId(assetId)
  }

  return (
    <div className="quick-dashboard">
      <section className="quick-overview" aria-labelledby="quick-overview-title">
        <div className="quick-overview-heading">
          <div>
            <h1 id="quick-overview-title">核心 ETF 快速看板</h1>
            <p>三张卡始终同屏比较；点击卡片展开完整证据。</p>
          </div>
          <span>{assets.length} 个标的 · {opportunityCount} 个机会形成中</span>
        </div>
        <div className="quick-overview-grid">
          {assets.map((asset) => {
            const quickView = quickViews[asset.id]
            const status = conclusionStatus(asset)
            const canOpenDetail = quickView !== undefined
            return (
              <button
                type="button"
                key={asset.id}
                className={`quick-overview-card quick-tone-${status.tone} ${asset.id === selectedAsset ? 'is-current' : ''} ${canOpenDetail ? '' : 'is-unavailable'}`}
                aria-label={canOpenDetail ? `查看 ${asset.id} 详细证据` : `${asset.id} 详细数据暂不可用`}
                aria-haspopup={canOpenDetail ? 'dialog' : undefined}
                disabled={!canOpenDetail}
                onClick={() => canOpenDetail && openDetail(asset.id)}
              >
                <span className="quick-overview-topline">
                  <span><strong>{asset.id}</strong><small>{asset.name}</small></span>
                  <span className="quick-status-badge"><span aria-hidden="true">{status.icon}</span>{status.label}</span>
                </span>
                <span className="quick-overview-conclusion">
                  <small>综合判断</small>
                  <strong>{quickView?.headline ?? '结论暂不可用'}</strong>
                  {quickView && <span className="quick-overview-readout">{decisionReadout(asset, quickView)}</span>}
                </span>
                <span className="quick-overview-action">
                  <span><small>当前动作</small><strong>{quickView?.action ?? '等待数据恢复'}</strong></span>
                  <span className="quick-overview-evidence"><small>证据构成</small><strong>{evidenceComposition(asset)}</strong></span>
                </span>
                <span className="quick-overview-footer">
                  <span>{canOpenDetail ? `${asset.id === selectedAsset ? '当前焦点 · ' : ''}查看详细证据` : '暂无详细数据'}</span>
                  {canOpenDetail && <span aria-hidden="true">→</span>}
                </span>
              </button>
            )
          })}
        </div>
      </section>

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
