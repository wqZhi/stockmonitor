import { useEffect, useMemo, useRef, useState } from 'react'

import type {
  OpportunityDetailDto,
  OpportunityFeedbackRating,
  OpportunityListItemDto,
  OpportunityStatusDto,
} from '../../api/opportunity'
import type { TrendDetailDto, TrendListItemDto, TrendStatusDto } from '../../api/trend'
import { filterRadarItems, opportunityDimensions, type RadarFilter } from './opportunity-radar-model'

export type RadarStatusView = OpportunityStatusDto
export type OpportunitySummaryView = OpportunityListItemDto
export type OpportunityDetailView = OpportunityDetailDto

export interface OpportunityRadarWorkspaceProps {
  readonly status?: RadarStatusView
  readonly items: readonly OpportunitySummaryView[]
  readonly closedItems: readonly OpportunitySummaryView[]
  readonly trendStatus?: TrendStatusDto
  readonly trendItems?: readonly TrendListItemDto[]
  readonly trendClosedItems?: readonly TrendListItemDto[]
  readonly trendDetail?: TrendDetailDto
  readonly trendEnabled?: boolean
  readonly historyLoading?: boolean
  readonly closedError?: string
  readonly loading: boolean
  readonly error?: string
  readonly stale?: boolean
  readonly detail?: OpportunityDetailView
  readonly detailLoading?: boolean
  readonly detailError?: string
  readonly watchlistSymbols: readonly string[]
  readonly actionStatusById?: Readonly<Record<string, string | undefined>>
  readonly actionErrorById?: Readonly<Record<string, string | undefined>>
  readonly feedbackPending?: boolean
  readonly feedbackStatus?: string
  readonly feedbackError?: string
  readonly watchlistMutationPending?: boolean
  readonly onRefresh: () => void
  readonly onOpenDetail: (id: string) => void
  readonly onOpenTrendDetail?: (id: string) => void
  readonly onCloseDetail: () => void
  readonly onAddToWatchlist: (opportunityId: string, ticker: string) => Promise<void>
  readonly onOpenFullAnalysis: (opportunityId: string, ticker: string, watched: boolean) => Promise<void>
  readonly onFeedback: (id: string, rating: OpportunityFeedbackRating) => Promise<void>
}

export function OpportunityRadarWorkspace(props: OpportunityRadarWorkspaceProps) {
  const { status, items, loading, error, stale, detail } = props
  const [filter, setFilter] = useState<RadarFilter>('ALL')
  const trendItems = props.trendItems ?? []
  const allItems = useMemo(() => [...items, ...trendItems], [items, trendItems])
  const trendHasTrustworthyEmpty = props.trendEnabled === true
    && (props.trendStatus?.health === 'EMPTY' || props.trendStatus?.health === 'READY')
    && props.trendStatus.lastSuccessfulSession !== null
  const filteredItems = useMemo(
    () => filterRadarItems(allItems, filter, props.watchlistSymbols),
    [allItems, filter, props.watchlistSymbols],
  )
  return (
    <section className="opportunity-radar" aria-labelledby="opportunity-radar-title" aria-busy={loading}>
      <header className="opportunity-radar-hero">
        <div>
          <span className="opportunity-shadow-badge">Shadow Mode</span>
          <h1 id="opportunity-radar-title">机会雷达</h1>
          <p>扫描 SEC 8-K/6-K 临床 topline 披露与收盘后价格趋势；用于研究复核，不发送通知。</p>
        </div>
        <button type="button" className="secondary-button" onClick={props.onRefresh} disabled={loading}>刷新页面数据</button>
      </header>

      {status && <RadarOverview status={status} trendStatus={props.trendStatus} trendEnabled={props.trendEnabled === true} />}
      <RadarFilters filter={filter} trendEnabled={props.trendEnabled === true} onChange={setFilter} />
      {stale && <div className="opportunity-state opportunity-state-warn" role="status">当前展示上次成功读取的数据，时间可能已经过期。</div>}
      {error && (
        <div className="opportunity-state opportunity-state-error" role="alert">
          <strong>{status || items.length > 0 ? '机会雷达部分读取失败' : '机会雷达暂不可用'}</strong><span>{error}</span>
          <button type="button" onClick={props.onRefresh}>重新加载</button>
        </div>
      )}
      {loading && !status ? (
        <div className="opportunity-state" role="status"><strong>正在读取机会雷达</strong><span>正在分别检查 SEC 扫描状态与活跃机会。</span></div>
      ) : allItems.length === 0 && !error && status?.health === 'NEVER_RUN' ? (
        <div className="opportunity-state opportunity-state-warn" role="status"><strong>SEC 扫描尚未成功运行</strong><span>当前不能把没有记录解释为没有符合规则的披露。</span></div>
      ) : allItems.length === 0 && !error && status?.health === 'DEGRADED' && trendHasTrustworthyEmpty ? (
        <div className="opportunity-state opportunity-state-warn" role="status"><strong>部分扫描能力暂不可用</strong><span>SEC 数据暂不可用；价格趋势扫描已完成，限定标的池当前没有符合固定规则的活跃候选。</span></div>
      ) : allItems.length === 0 && !error && status?.health === 'DEGRADED' ? (
        <div className="opportunity-state opportunity-state-warn" role="status"><strong>暂时无法确认是否有活跃机会</strong><span>等待 SEC 扫描恢复后再判断；不会把不完整读取显示成可信空态。</span></div>
      ) : allItems.length === 0 && !error ? (
        <div className="opportunity-state" role="status"><strong>当前没有符合规则的活跃机会</strong><span>{props.trendEnabled ? '这里只展示通过固定临床事实规则或限定标的池价格趋势规则的记录。' : '扫描仍在运行；这里只展示通过固定临床事实规则的披露。'}</span></div>
      ) : allItems.length > 0 ? (
        <section className="opportunity-list" aria-label="活跃机会">
          <div className="opportunity-section-heading"><div><h2>活跃机会</h2><p>{filteredItems.length} 条 · 不按涨幅或结果排序</p></div></div>
          {filteredItems.length === 0 ? <div className="opportunity-state" role="status">当前筛选中没有可展示的真实机会。</div> : <div className="opportunity-card-grid">
            {filteredItems.map((item) => item.opportunityType === 'PRICE_TREND' ? (
              <TrendCard
                key={item.id}
                item={item}
                watched={props.watchlistSymbols.some((symbol) => symbol.toUpperCase() === item.ticker.toUpperCase())}
                actionStatus={props.actionStatusById?.[item.id]}
                actionError={props.actionErrorById?.[item.id]}
                watchlistMutationPending={props.watchlistMutationPending}
                onOpenDetail={props.onOpenTrendDetail ?? (() => undefined)}
                onAddToWatchlist={props.onAddToWatchlist}
                onOpenFullAnalysis={props.onOpenFullAnalysis}
              />
            ) : <OpportunityCard
              key={item.id}
              item={item}
              watched={props.watchlistSymbols.some((symbol) => symbol.toUpperCase() === item.ticker.toUpperCase())}
              actionStatus={props.actionStatusById?.[item.id]}
              actionError={props.actionErrorById?.[item.id]}
              watchlistMutationPending={props.watchlistMutationPending}
              onOpenDetail={props.onOpenDetail}
              onAddToWatchlist={props.onAddToWatchlist}
              onOpenFullAnalysis={props.onOpenFullAnalysis}
            />)}
          </div>}
        </section>
      ) : null}

      <OpportunityHistory
        items={[...props.closedItems, ...(props.trendClosedItems ?? [])]}
        loading={props.historyLoading}
        error={props.closedError}
        onOpenDetail={props.onOpenDetail}
        onOpenTrendDetail={props.onOpenTrendDetail ?? (() => undefined)}
      />

      {(detail || props.detailLoading || props.detailError) && (
        <OpportunityDetailDrawer
          detail={detail}
          loading={props.detailLoading}
          error={props.detailError}
          feedbackPending={props.feedbackPending}
          feedbackStatus={props.feedbackStatus}
          feedbackError={props.feedbackError}
          onClose={props.onCloseDetail}
          onFeedback={props.onFeedback}
        />
      )}
      {props.trendDetail && (
        <TrendDetailDrawer detail={props.trendDetail} onClose={props.onCloseDetail} />
      )}
    </section>
  )
}

function RadarOverview({ status, trendStatus, trendEnabled }: { readonly status: RadarStatusView; readonly trendStatus?: TrendStatusDto; readonly trendEnabled: boolean }) {
  const degraded = status.health === 'DEGRADED'
  return (
    <div className="opportunity-overview-grid">
      <section className={`opportunity-overview-panel ${degraded ? 'is-degraded' : ''}`} aria-label="运行健康">
        <header><h2>运行健康</h2><span>{status.health}</span></header>
        <dl><div><dt>扫描范围</dt><dd>SEC {status.scanScope.forms.join('/')} · 临床 topline</dd></div><div><dt>最近成功扫描</dt><dd>{status.sec.lastSuccessAt ? formatEastern(status.sec.lastSuccessAt) : '尚无成功记录'}</dd></div><div><dt>行情节奏</dt><dd>约延迟 15 分钟</dd></div><div><dt>市场数据时间</dt><dd>{status.market.marketDataAt ? formatEastern(status.market.marketDataAt) : '尚无行情数据'}</dd></div></dl>
        {degraded && <p role="status"><strong>部分数据暂不可用</strong>{status.sec.error ? `：${status.sec.error}` : '；保留已成功读取的记录。'}</p>}
      </section>
      <section className="opportunity-overview-panel" aria-label="能力覆盖"><header><h2>能力覆盖</h2><span>当前接入</span></header><ul className="opportunity-capabilities"><li><strong>突发催化</strong><span>SEC 临床 topline · 已接入</span></li><li><strong>延迟行情</strong><span>约 15 分钟 · 已接入</span></li><li><strong>趋势机会</strong><span>{trendEnabled ? `价格与成交量 · 已接入${trendStatus?.lastSuccessfulSession ? ` · ${trendStatus.lastSuccessfulSession}` : ''}` : '未接入'}</span></li><li><strong>市场异动反查 / IR / FDA / 新闻 / 通知</strong><span>未接入</span></li></ul></section>
      <section className="opportunity-overview-panel" aria-label="Shadow 复核"><header><h2>Shadow 复核</h2><span>真实记录</span></header><dl className="opportunity-review-stats"><div><dt>待解析结果</dt><dd>{status.outcomeCounts.pending}</dd></div><div><dt>已解析结果</dt><dd>{status.outcomeCounts.resolved}</dd></div><div><dt>有帮助</dt><dd>{status.feedbackCounts.useful}</dd></div><div><dt>噪声 / 易误解</dt><dd>{status.feedbackCounts.noisy + status.feedbackCounts.misleading}</dd></div></dl></section>
    </div>
  )
}

function RadarFilters({ filter, trendEnabled, onChange }: { readonly filter: RadarFilter; readonly trendEnabled: boolean; readonly onChange: (filter: RadarFilter) => void }) {
  return <nav className="opportunity-filters" aria-label="机会类型筛选">
    <button type="button" aria-pressed={filter === 'ALL'} onClick={() => onChange('ALL')}>全部</button>
    <button type="button" aria-pressed={filter === 'CATALYST'} onClick={() => onChange('CATALYST')}>突发催化</button>
    {trendEnabled ? <button type="button" aria-pressed={filter === 'TREND'} onClick={() => onChange('TREND')}>趋势机会</button> : <button type="button" disabled title="趋势识别引擎尚未接入">趋势机会 · 未接入</button>}
    <button type="button" aria-pressed={filter === 'WATCHLIST'} onClick={() => onChange('WATCHLIST')}>我的自选</button>
  </nav>
}

function OpportunityCard({ item, watched, actionStatus, actionError, watchlistMutationPending, onOpenDetail, onAddToWatchlist, onOpenFullAnalysis }: {
  readonly item: OpportunitySummaryView
  readonly watched: boolean
  readonly actionStatus?: string
  readonly actionError?: string
  readonly watchlistMutationPending?: boolean
  readonly onOpenDetail: (id: string) => void
  readonly onAddToWatchlist: (opportunityId: string, ticker: string) => Promise<void>
  readonly onOpenFullAnalysis: (opportunityId: string, ticker: string, watched: boolean) => Promise<void>
}) {
  const dimensions = opportunityDimensions(item)
  return (
    <article className="opportunity-card">
      <header><div><span className="opportunity-shadow-badge">Shadow</span><h3>{item.ticker}</h3><p>{item.issuer}</p></div><MarketStateBadge value={item.marketState} /></header>
      <dl className="opportunity-facts">
        <div><dt>研究阶段</dt><dd>{phaseLabel(item.phase)} · {resultTypeLabel(item.resultType)}</dd></div>
        <div><dt>主要终点</dt><dd>{endpointLabel(item.primaryEndpoint)}</dd></div>
        <div><dt>安全性原文信号</dt><dd>{safetyLabel(item.safety)}</dd></div>
        <div><dt>延展状态</dt><dd>{extensionLabel(item.extensionState)}</dd></div>
      </dl>
      <dl className="opportunity-dimensions">
        <div><dt>Direction</dt><dd>{dimensions.direction}</dd></div>
        <div><dt>机会强度</dt><dd>{dimensions.strength}</dd></div>
        <div><dt>Market Confirmation</dt><dd>{dimensions.marketConfirmation}</dd></div>
        <div><dt>Entry State</dt><dd>{dimensions.entryState}</dd></div>
      </dl>
      <div className="opportunity-times">
        <span>SEC accepted <time dateTime={item.acceptedAt}>{formatEastern(item.acceptedAt)}</time></span>
        <span>本机 discovered <time dateTime={item.observedAt}>{formatEastern(item.observedAt)}</time></span>
      </div>
      <div className="opportunity-prices">
        <span>参考价 <strong>{formatPrice(item.referencePrice)}</strong><small>{item.referencePriceAt ? formatEastern(item.referencePriceAt) : '时间缺失'}</small></span>
        <span>最近可用价 <strong>{formatPrice(item.currentPrice)}</strong><small>{item.marketDataAt ? formatEastern(item.marketDataAt) : '时间缺失'}</small></span>
      </div>
      <p className="opportunity-uncertainty"><strong>最大不确定性</strong>{item.uncertainty}</p>
      <footer>
        {watched ? <button type="button" className="secondary-button" disabled>已在自选</button> : <button type="button" className="secondary-button" disabled={watchlistMutationPending} onClick={() => void onAddToWatchlist(item.id, item.ticker).catch(() => undefined)}>{watchlistMutationPending ? '正在加入…' : '加入自选'}</button>}
        <button type="button" className="secondary-button" onClick={() => onOpenDetail(item.id)}>快速查看</button>
        <button type="button" onClick={() => void onOpenFullAnalysis(item.id, item.ticker, watched).catch(() => undefined)}>全面分析</button>
      </footer>
      {actionStatus && <p className="opportunity-action-status" role="status">{actionStatus}</p>}
      {actionError && <p className="opportunity-action-error" role="alert">{actionError}</p>}
    </article>
  )
}

function TrendCard({ item, watched, actionStatus, actionError, watchlistMutationPending, onOpenDetail, onAddToWatchlist, onOpenFullAnalysis }: {
  readonly item: TrendListItemDto
  readonly watched: boolean
  readonly actionStatus?: string
  readonly actionError?: string
  readonly watchlistMutationPending?: boolean
  readonly onOpenDetail: (id: string) => void
  readonly onAddToWatchlist: (opportunityId: string, ticker: string) => Promise<void>
  readonly onOpenFullAnalysis: (opportunityId: string, ticker: string, watched: boolean) => Promise<void>
}) {
  return (
    <article className="opportunity-card opportunity-trend-card">
      <header><div><span className="opportunity-shadow-badge">价格趋势 · Market-only Shadow</span><h3>{item.ticker}</h3><p>{item.issuer}</p></div><span className={`opportunity-market-state state-${item.phase.toLowerCase()}`}>{trendPhaseLabel(item.phase)}</span></header>
      <dl className="opportunity-facts opportunity-trend-evidence">
        <div className="trend-evidence-grades"><dt>A–D 证据</dt><dd>{item.evidence.map((evidence) => <span key={evidence.grade} className={evidence.passed ? 'is-passed' : 'is-not-passed'}>{evidence.grade} {evidence.passed ? '通过' : '未通过'}</span>)}</dd></div>
        <div><dt>相对 SPY</dt><dd>{formatPercent(item.spyRelativeStrengthPct)}</dd></div>
        <div><dt>相对 SMH</dt><dd>{formatPercent(item.smhRelativeStrengthPct)}</dd></div>
        <div><dt>成交量比率</dt><dd>{formatRatio(item.volumeRatio)}</dd></div>
        <div><dt>同业广度</dt><dd>{formatPercent(item.peerBreadthPct)}</dd></div>
        <div><dt>数据新鲜度</dt><dd>{trendFreshnessLabel(item.freshness)}</dd></div>
      </dl>
      <div className="opportunity-times opportunity-trend-coverage">
        <span>截至交易日 <strong>{item.asOfSession}</strong></span>
        <span>覆盖 {item.coverage.observedSessions}/{item.coverage.requiredSessions} 个交易日 · {item.coverage.observedPeers}/{item.coverage.requiredPeers} 个同业</span>
      </div>
      <p className="opportunity-uncertainty"><strong>数据边界</strong>{item.uncertainty}</p>
      <footer>
        {watched ? <button type="button" className="secondary-button" disabled>已在自选</button> : <button type="button" className="secondary-button" disabled={watchlistMutationPending} onClick={() => void onAddToWatchlist(item.id, item.ticker).catch(() => undefined)}>{watchlistMutationPending ? '正在加入…' : '加入自选'}</button>}
        <button type="button" className="secondary-button" onClick={() => onOpenDetail(item.id)}>快速查看</button>
        <button type="button" onClick={() => void onOpenFullAnalysis(item.id, item.ticker, watched).catch(() => undefined)}>全面分析</button>
      </footer>
      {actionStatus && <p className="opportunity-action-status" role="status">{actionStatus}</p>}
      {actionError && <p className="opportunity-action-error" role="alert">{actionError}</p>}
    </article>
  )
}

function OpportunityHistory({ items, loading, error, onOpenDetail, onOpenTrendDetail }: {
  readonly items: readonly (OpportunitySummaryView | TrendListItemDto)[]
  readonly loading?: boolean
  readonly error?: string
  readonly onOpenDetail: (id: string) => void
  readonly onOpenTrendDetail: (id: string) => void
}) {
  return <section className="opportunity-history" aria-labelledby="opportunity-history-title"><div className="opportunity-section-heading"><div><h2 id="opportunity-history-title">历史机会</h2><p>仅展示真实 CLOSED 记录，用于回看规则表现。</p></div></div>{loading ? <div className="opportunity-state" role="status">正在读取历史机会…</div> : error ? <div className="opportunity-state opportunity-state-error" role="alert"><strong>历史机会暂不可用</strong><span>{error}</span></div> : items.length === 0 ? <div className="opportunity-state" role="status">暂无历史机会记录。</div> : <div className="opportunity-history-list">{items.map((item) => {
    const isTrend = item.opportunityType === 'PRICE_TREND'
    return <article key={item.id}><div><strong>{item.ticker}</strong><span>{item.issuer}</span></div><dl><div><dt>类型</dt><dd>{isTrend ? '价格趋势' : '突发催化'}</dd></div><div><dt>关闭前状态</dt><dd>{isTrend ? trendPhaseLabel(item.phase) : marketStateLabel(item.marketState)}</dd></div><div><dt>最后更新</dt><dd>{formatEastern(item.updatedAt)}</dd></div></dl><button type="button" className="secondary-button" onClick={() => isTrend ? onOpenTrendDetail(item.id) : onOpenDetail(item.id)}>快速查看</button></article>
  })}</div>}</section>
}

function TrendDetailDrawer({ detail, onClose }: { readonly detail: TrendDetailDto; readonly onClose: () => void }) {
  const drawerRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    return () => { previousFocusRef.current?.focus(); previousFocusRef.current = null }
  }, [])

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current(); return }
    if (event.key !== 'Tab' || !drawerRef.current) return
    const focusable = getFocusableElements(drawerRef.current)
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) { event.preventDefault(); drawerRef.current.focus(); return }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  return (
    <div className="drawer-backdrop opportunity-drawer-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside ref={drawerRef} className="opportunity-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="trend-detail-title" aria-describedby="trend-detail-boundary" tabIndex={-1} onKeyDown={onKeyDown}>
        <header><div><span>价格趋势 Shadow 详情</span><h2 id="trend-detail-title">{detail.ticker} · {detail.issuer}</h2></div><button ref={closeRef} type="button" className="icon-button" aria-label="关闭趋势详情" onClick={onClose}>×</button></header>
        <div className="opportunity-detail-body">
          <p id="trend-detail-boundary" className="opportunity-boundary">{detail.researchBoundary}</p>
          <section><h3>收盘后证据</h3><ul className="opportunity-evidence">{detail.evidence.map((evidence) => <li key={evidence.grade}><strong>{evidence.grade} · {trendDimensionLabel(evidence.dimension)}</strong><p>{evidence.explanation} · {evidence.passed ? '满足固定规则' : '未满足固定规则'}</p></li>)}</ul></section>
          <section><h3>规则为何触发</h3><p>规则版本 {detail.ruleVersion} · 截至交易日 {detail.asOfSession}</p><ul>{detail.qualificationReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></section>
          <section><h3>状态时间线</h3><ol className="opportunity-timeline">{detail.timeline.map((entry, index) => <li key={`${entry.asOfSession}-${index}`}><time dateTime={entry.recordedAt}>{entry.asOfSession}</time><strong>{trendPhaseLabel(entry.phase)}</strong><p>{entry.reason}</p></li>)}</ol></section>
          <section><h3>失效与过期条件</h3><p>{detail.expiryCondition}</p></section>
        </div>
      </aside>
    </div>
  )
}

function OpportunityDetailDrawer({ detail, loading, error, feedbackPending, feedbackStatus, feedbackError, onClose, onFeedback }: {
  readonly detail?: OpportunityDetailView
  readonly loading?: boolean
  readonly error?: string
  readonly feedbackPending?: boolean
  readonly feedbackStatus?: string
  readonly feedbackError?: string
  readonly onClose: () => void
  readonly onFeedback: (id: string, rating: OpportunityFeedbackRating) => Promise<void>
}) {
  const drawerRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    return () => { previousFocusRef.current?.focus(); previousFocusRef.current = null }
  }, [])

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current(); return }
    if (event.key !== 'Tab' || !drawerRef.current) return
    const focusable = getFocusableElements(drawerRef.current)
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) { event.preventDefault(); drawerRef.current.focus(); return }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  return (
    <div className="drawer-backdrop opportunity-drawer-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside ref={drawerRef} className="opportunity-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="opportunity-detail-title" aria-describedby="opportunity-detail-boundary" tabIndex={-1} onKeyDown={onKeyDown}>
        <header><div><span>Shadow 研究详情</span><h2 id="opportunity-detail-title">{detail ? `${detail.ticker} · ${detail.issuer}` : '机会详情'}</h2></div><button ref={closeRef} type="button" className="icon-button" aria-label="关闭机会详情" onClick={onClose}>×</button></header>
        {loading && <div className="opportunity-state" role="status">正在读取事实与证据…</div>}
        {error && <div className="opportunity-state opportunity-state-error" role="alert">{error}</div>}
        {detail && (
          <div className="opportunity-detail-body">
            <p id="opportunity-detail-boundary" className="opportunity-boundary">{detail.researchBoundary}</p>
            <section><h3>官方来源与关键时点</h3><p><a href={detail.source.filingUrl} target="_blank" rel="noreferrer">打开 SEC filing</a>{detail.source.exhibitUrl && <> · <a href={detail.source.exhibitUrl} target="_blank" rel="noreferrer">打开 SEC exhibit</a></>}</p><dl><div><dt>SEC accepted</dt><dd>{formatEastern(detail.acceptedAt)}</dd></div><div><dt>本机 discovered</dt><dd>{formatEastern(detail.observedAt)}</dd></div><div><dt>行情数据时间</dt><dd>{detail.marketDataAt ? formatEastern(detail.marketDataAt) : '缺失'}</dd></div></dl></section>
            <section><h3>事实与证据片段</h3><ul className="opportunity-evidence">{detail.evidence.map((span, index) => <li key={`${span.fact ?? 'evidence'}-${index}`}><strong>{span.fact ?? '原文证据'}</strong><p>{span.excerpt}</p></li>)}</ul></section>
            <section><h3>规则为何触发</h3><p>规则版本 {detail.ruleVersion}</p><ul>{detail.qualificationReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></section>
            <section><h3>市场反应与观察结果</h3><p><MarketStateBadge value={detail.marketState} /> · {extensionLabel(detail.extensionState)}</p><div className="opportunity-outcomes">{detail.outcomes.map((outcome) => <div key={outcome.horizon}><strong>{outcome.horizon}</strong><span>{outcome.status === 'RESOLVED' ? formatPercent(outcome.returnPct) : '待解析'}</span><small>相对 SPY {outcome.status === 'RESOLVED' ? formatPercent(outcome.spyAdjustedReturnPct) : '—'}</small></div>)}</div></section>
            <section><h3>状态时间线</h3><ol className="opportunity-timeline">{detail.timeline.map((entry, index) => <li key={`${entry.recordedAt}-${index}`}><time dateTime={entry.recordedAt}>{formatEastern(entry.recordedAt)}</time><strong>{marketStateLabel(entry.marketState)}</strong><p>{entry.reason}</p></li>)}</ol></section>
            <section><h3>失效与过期条件</h3><p>{detail.expiryCondition}</p></section>
            <section className="opportunity-feedback"><h3>Shadow 反馈</h3><p>只用于人工评审，不改变规则、状态或排序。</p><div>{(['USEFUL', 'NOISY', 'MISLEADING'] as const).map((rating) => <button key={rating} type="button" disabled={feedbackPending} onClick={() => void onFeedback(detail.id, rating)}>{feedbackLabel(rating)} <small>{rating}</small></button>)}</div>{feedbackStatus && <p role="status">{feedbackStatus}</p>}{feedbackError && <p role="alert">{feedbackError}</p>}</section>
          </div>
        )}
      </aside>
    </div>
  )
}

function MarketStateBadge({ value }: { readonly value: string }) {
  return <span className={`opportunity-market-state state-${value.toLowerCase()}`}>{marketStateLabel(value)}</span>
}

function marketStateLabel(value: string): string {
  return ({ PENDING_DATA: '等待行情', DELAYED: '行情延迟', CONFIRMING: '市场反应观察中', CONFIRMED: '市场反应已满足规则', DIVERGING: '市场反应分化' } as Record<string, string>)[value] ?? '行情状态未知'
}

function phaseLabel(value: string): string { return ({ PHASE_2B: 'Phase 2b', PHASE_3: 'Phase 3' } as Record<string, string>)[value] ?? '阶段未明确' }
function resultTypeLabel(value: string): string { return ({ TOPLINE: 'Topline', FINAL: '最终结果' } as Record<string, string>)[value] ?? '结果类型未明确' }
function endpointLabel(value: string): string { return ({ MET: '主终点已达到', NOT_MET: '主终点未达到', MIXED: '主终点结果混合' } as Record<string, string>)[value] ?? '主终点未明确' }
function safetyLabel(value: string): string { return value === 'NO_EXPLICIT_NEW_SIGNAL' ? '原文未明确出现新安全信号' : value === 'EXPLICIT_CONCERN' ? '原文明示安全担忧' : '安全信息未明确' }
function extensionLabel(value: string): string { return ({ UNKNOWN: '延展未知', NOT_EXTENDED: '未见延展', MOVING: '继续观察', EXTENDED: '反应延展', FADED: '反应减弱' } as Record<string, string>)[value] ?? '延展未知' }
function trendPhaseLabel(value: string): string { return ({ FORMING: '趋势形成中', CONFIRMED: '趋势已确认', EXTENDED: '趋势延展', FADED: '趋势减弱' } as Record<string, string>)[value] ?? '趋势状态未知' }
function trendFreshnessLabel(value: string): string { return ({ CURRENT: '已更新至最近完整交易日', STALE: '数据已过期', MISSING: '数据缺失' } as Record<string, string>)[value] ?? '数据状态未知' }
function trendDimensionLabel(value: string): string { return ({ STRUCTURE: '结构', RELATIVE_STRENGTH: '相对强度', VOLUME: '成交量', BREADTH: '同业广度' } as Record<string, string>)[value] ?? '证据' }
function feedbackLabel(value: OpportunityFeedbackRating): string { return value === 'USEFUL' ? '有帮助' : value === 'NOISY' ? '噪声较多' : '容易误解' }
function formatPrice(value?: number | null): string { return typeof value === 'number' && Number.isFinite(value) ? `$${value.toFixed(2)}` : '缺失' }
function formatPercent(value?: number | null): string { return typeof value === 'number' && Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(2)}%` : '—' }
function formatRatio(value?: number | null): string { return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)}×` : '—' }
function formatEastern(timestamp: string): string {
  const parsed = new Date(timestamp)
  if (!Number.isFinite(parsed.getTime())) return '时间无效'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(parsed)
}
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')].filter((element) => !element.hidden)
}
