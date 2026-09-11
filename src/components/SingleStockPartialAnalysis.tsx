import type { SingleStockAnalysis } from '../api/singleStockAnalysis'
import type { WatchlistItem } from '../api/watchlist'
import type { SingleStockResearch } from '../api/singleStockResearch'
import type { DashboardMode } from '../lib/preferences'
import { CapabilityBadge, RuleValidationBadge } from './CapabilityBadge'
import { SingleStockResearchPanel } from './SingleStockResearchPanel'

interface SingleStockPartialAnalysisProps {
  readonly item: WatchlistItem
  readonly mode: DashboardMode
  readonly data?: SingleStockAnalysis
  readonly loading: boolean
  readonly error?: string
  readonly isHistorical: boolean
  readonly onRefresh: () => Promise<unknown>
  readonly research?: {
    readonly data?: SingleStockResearch
    readonly loading: boolean
    readonly error?: string
    readonly isHistorical: boolean
    readonly onRefresh: () => Promise<unknown>
  }
}

const missingCapabilityLabels: Readonly<Record<string, string>> = {
  SECTOR_BENCHMARK: '行业基准',
  FUNDAMENTALS_AND_VALUATION: '公司基本面与估值',
  EARNINGS_EXPECTATIONS: '财报预期',
  COMPANY_NEWS_AND_EVENTS: '公司新闻与事件',
}

function formatPercent(value: number) {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function formatMarketDataAt(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

function MissingCapabilities({ values }: { readonly values: readonly string[] }) {
  return (
    <section className="single-stock-missing" aria-labelledby="single-stock-missing-title">
      <h2 id="single-stock-missing-title">尚未接入的能力</h2>
      <ul>{values.map((value) => <li key={value}>{missingCapabilityLabels[value] ?? value}</li>)}</ul>
    </section>
  )
}

function ObservationMetrics({ data, compact }: { readonly data: SingleStockAnalysis; readonly compact: boolean }) {
  if (data.capabilityCoverage === 'QUOTE_ONLY') {
    return (
      <div className="single-stock-quote-only">
        {data.quote ? <div className="single-stock-metrics is-compact">
          <div><span>最新收盘</span><strong>{data.quote.latestClose.toFixed(2)}</strong></div>
          <div><span>日涨跌</span><strong>{formatPercent(data.quote.dailyChangePct)}</strong></div>
        </div> : null}
        <p>{data.reason}</p>
      </div>
    )
  }

  const observation = data.observation
  const metrics = compact ? [
    ['最新收盘', observation.latestClose.toFixed(2)],
    ['20 日收益', formatPercent(observation.return20dPct)],
    ['相对 SPY 强弱', formatPercent(observation.relativeStrength20dPct)],
  ] : [
    ['最新收盘', observation.latestClose.toFixed(2)],
    ['日涨跌', formatPercent(observation.dailyChangePct)],
    ['20 日收益', formatPercent(observation.return20dPct)],
    ['相对成交量', `${observation.relativeVolume20d.toFixed(2)}×`],
    ['20 日年化实现波动率', `${observation.realizedVolatility20dPct.toFixed(2)}%`],
    ['SPY 20 日收益', formatPercent(observation.spyReturn20dPct)],
    ['相对 SPY 强弱', formatPercent(observation.relativeStrength20dPct)],
  ]
  return <div className={`single-stock-metrics ${compact ? 'is-compact' : ''}`}>{metrics.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
}

function CompanyReference({ data }: { readonly data: SingleStockAnalysis }) {
  return (
    <section className="single-stock-profile" aria-labelledby="single-stock-profile-title">
      <div><h2 id="single-stock-profile-title">公司参考信息</h2><span>Massive 元数据 · 行业分类参考，不是基本面或估值</span></div>
      <dl>
        <div><dt>主要交易所</dt><dd>{data.profile.primaryExchange ?? '暂无'}</dd></div>
        <div><dt>SIC</dt><dd>{data.profile.sicCode ?? '暂无'}</dd></div>
        <div><dt>SIC 描述</dt><dd>{data.profile.sicDescription ?? '暂无'}</dd></div>
      </dl>
    </section>
  )
}

export function SingleStockPartialAnalysis(props: SingleStockPartialAnalysisProps) {
  const { item, mode, data, loading, error, isHistorical, onRefresh, research } = props
  const coverage = data?.capabilityCoverage ?? item.assessment.capabilityCoverage
  const validation = data?.ruleValidationStatus ?? item.assessment.ruleValidationStatus
  const missingCapabilities = data?.missingCapabilities ?? ['SECTOR_BENCHMARK', 'FUNDAMENTALS_AND_VALUATION', 'EARNINGS_EXPECTATIONS', 'COMPANY_NEWS_AND_EVENTS']

  if (mode === 'personalized') {
    return (
      <section className="single-stock-analysis single-stock-personalization-lock" aria-labelledby="single-stock-title">
        <div className="single-stock-lock-icon" aria-hidden="true">—</div>
        <h1 id="single-stock-title">个性化决策暂不适用于单股</h1>
        <p>{item.symbol} 当前属于 PARTIAL / UNVALIDATED，仅提供观察，不生成投入金额、仓位行动或纸面建议。</p>
        <p>公司基本面、财报预期、行业基准与公司事件尚未接入，因此不会生成完整买卖结论或个性化金额。</p>
      </section>
    )
  }

  return (
    <section className="single-stock-analysis" aria-labelledby="single-stock-title" aria-busy={loading}>
      <header>
        <div><span className="eyebrow">单股部分观察 · 仅研究</span><h1 id="single-stock-title">{item.symbol} <small>{item.displayName}</small></h1></div>
        <div className="dynamic-etf-badges"><CapabilityBadge coverage={coverage} /><RuleValidationBadge status={validation} /></div>
      </header>
      <div className="single-stock-boundary">当前为单股部分分析，仅提供价格、成交量、波动率和相对 SPY 的观察。公司基本面、财报预期、行业基准与公司事件尚未接入，因此不会生成完整买卖结论或个性化金额。</div>
      {error && <div className="single-stock-error" role="alert"><div><strong>{isHistorical ? '暂时无法更新，继续显示历史观察' : '单股观察暂不可用'}</strong><span>{error}</span></div><button type="button" onClick={() => void onRefresh()}>重新读取</button></div>}
      {!data && loading ? <div className="single-stock-loading" role="status">正在读取 {item.symbol} 与 SPY 的已完成日线…</div> : null}
      {!data && !loading && !error ? <div className="single-stock-loading" role="status">尚无可用的单股观察。</div> : null}
      {data ? <>
        {(isHistorical || data.freshness.status === 'STALE') && <div className="single-stock-history" role="status">历史观察 · 数据已过期，请结合数据时点阅读。</div>}
        <ObservationMetrics data={data} compact={mode === 'quick'} />
        {mode === 'advanced' ? <CompanyReference data={data} /> : null}
        <div className="single-stock-provenance">
          <div><span>数据来源</span><strong>{data.provider.label}</strong></div>
          <div><span>数据时点</span><strong>{formatMarketDataAt(data.marketDataAt)}</strong></div>
          <div><span>新鲜度</span><strong>{data.freshness.status === 'FRESH' ? '有效' : '已过期'}</strong></div>
          <div><span>模板</span><strong>{data.templateVersion}</strong></div>
        </div>
      </> : null}
      <MissingCapabilities values={missingCapabilities} />
      {research ? <SingleStockResearchPanel
        symbol={item.symbol}
        mode={mode}
        data={research.data}
        loading={research.loading}
        error={research.error}
        isHistorical={research.isHistorical}
        onRefresh={research.onRefresh}
      /> : null}
    </section>
  )
}
