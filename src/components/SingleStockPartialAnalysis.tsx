import type { SingleStockAnalysis, DrawdownDecomposition, DrawdownClassification, FinancialSafety, SafetyRating, DrawdownGridPlan, ValuationPercentile } from '../api/singleStockAnalysis'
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


const DRAWDOWN_COPY: Record<DrawdownClassification, { title: string; tone: string }> = {
  SECTOR_CYCLE: { title: '板块级下跌', tone: 'sector' },
  STOCK_SPECIFIC: { title: '公司自身问题', tone: 'stock' },
  BROAD_MARKET: { title: '系统性回撤', tone: 'broad' },
  NOT_IN_DRAWDOWN: { title: '未进入回撤区间', tone: 'none' },
  UNMAPPED: { title: '未收录行业归属', tone: 'none' },
  INSUFFICIENT_DATA: { title: '数据不足', tone: 'none' },
}

const pct = (value: number | undefined): string => value === undefined ? '—' : `${value > 0 ? '+' : ''}${value}%`

/**
 * The one comparison a price chart cannot make: is the sector down with it, or is it
 * down alone? Shown for every watchlist symbol, because unlike the six voting sectors
 * this is computed per stock rather than shared across the whole market.
 */
function DrawdownDecompositionPanel({ data }: { data: DrawdownDecomposition | undefined }) {
  // Arrives over the network: an older server, or a response shape that predates this
  // panel, must degrade to showing nothing rather than taking the whole analysis down.
  const copy = data ? DRAWDOWN_COPY[data.classification] : undefined
  if (!data || !copy) return null
  return (
    <section className={`single-stock-drawdown drawdown-${copy.tone}`} aria-labelledby="drawdown-title">
      <header>
        <h2 id="drawdown-title">回撤分解</h2>
        <strong>{copy.title}</strong>
      </header>
      <p className="drawdown-reason">{data.reason}</p>
      <dl className="drawdown-layers">
        <div><dt>{data.symbol}</dt><dd>{pct(data.stockDrawdownPct)}</dd></div>
        <div>
          <dt>{data.sectorLabel ?? '行业'}{data.sectorEtf ? `（${data.sectorEtf}）` : ''}</dt>
          <dd>{pct(data.sectorDrawdownPct)}</dd>
        </div>
        <div><dt>大盘（SPY）</dt><dd>{pct(data.marketDrawdownPct)}</dd></div>
      </dl>
      <p className="drawdown-note">距 52 周高点的跌幅。分类阈值为临时值，未做 beta 调整，仅用于描述而非交易触发。</p>
    </section>
  )
}


const SAFETY_COPY: Record<SafetyRating, { title: string; tone: string }> = {
  RESILIENT: { title: '财务稳健', tone: 'ok' },
  MODERATE: { title: '需留意', tone: 'watch' },
  HIGH_RISK: { title: '偿付能力存疑', tone: 'risk' },
  INSUFFICIENT_DATA: { title: '无法评估', tone: 'unknown' },
}

const ratio = (value: number | undefined): string => value === undefined ? '—' : `${value}x`

/**
 * The safety gate for adding to a position. Shown only when SEC data actually resolved:
 * an absent panel means "not checked", and must never be read as "checked and safe".
 */
function FinancialSafetyPanel({ data }: { data: FinancialSafety | undefined }) {
  const copy = data ? SAFETY_COPY[data.rating] : undefined
  if (!data || !copy) {
    return (
      <section className="single-stock-safety safety-unknown" aria-labelledby="safety-title">
        <header><h2 id="safety-title">财务安全</h2><strong>未检查</strong></header>
        <p className="safety-reason">未取到该标的的 SEC 财报数据（可能未收录、为 ADR，或 SEC 暂不可用）。未检查不等于安全。</p>
      </section>
    )
  }
  return (
    <section className={`single-stock-safety safety-${copy.tone}`} aria-labelledby="safety-title">
      <header><h2 id="safety-title">财务安全</h2><strong>{copy.title}</strong></header>
      <ul className="safety-reasons">{data.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
      <dl className="safety-metrics">
        <div><dt>经营现金流</dt><dd>{data.operatingCashFlow === undefined ? '—' : `${(data.operatingCashFlow / 1e9).toFixed(1)}B`}</dd></div>
        <div><dt>净负债/EBITDA</dt><dd>{ratio(data.netDebtToEbitda)}</dd></div>
        <div><dt>利息保障</dt><dd>{ratio(data.interestCoverage)}</dd></div>
        <div><dt>现金/短期债务</dt><dd>{ratio(data.cashToShortTermDebt)}</dd></div>
      </dl>
      <p className="safety-note">
        来自 SEC XBRL 年报，截至 {data.asOf ?? '—'}，滞后一个季度。阈值为通用信用分析经验值，未经本地验证；
        仅用于回答"会不会归零"，不评估估值或成长性。含金融子公司的企业（如汽车厂商）利息支出属经营成本，此处读数偏严。
      </p>
    </section>
  )
}


const usd = (cents: number): string => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })}`

/**
 * The ladder, with the bands the current decline has already reached marked. Deliberately
 * shows the whole plan rather than a single "buy now" number: seeing the untriggered
 * depths is what makes the position cap legible before the decline gets there.
 */
function DrawdownGridPanel({ data }: { data: DrawdownGridPlan | undefined }) {
  if (!data) {
    return (
      <section className="single-stock-grid grid-absent" aria-labelledby="grid-title">
        <header><h2 id="grid-title">回撤网格</h2><strong>未配置</strong></header>
        <p className="grid-reason">尚未保存组合规模与现金约束，无法计算金额与仓位上限。请先在个性化决策中填写。</p>
      </section>
    )
  }
  if (data.status === 'BLOCKED') {
    return (
      <section className="single-stock-grid grid-blocked" aria-labelledby="grid-title">
        <header><h2 id="grid-title">回撤网格</h2><strong>不启动</strong></header>
        <p className="grid-reason">{data.blockedReason}</p>
      </section>
    )
  }
  return (
    <section className="single-stock-grid grid-eligible" aria-labelledby="grid-title">
      <header>
        <h2 id="grid-title">回撤网格</h2>
        <strong>{data.deepestTriggeredPct === undefined ? '等待第一档' : `已到 ${data.deepestTriggeredPct}% 档`}</strong>
      </header>
      <p className="grid-summary">
        当前距高点 {data.currentDrawdownPct ?? '—'}%，总额度 {usd(data.totalAllocationCents)}，
        加满后单票不超过 {data.maxPositionBps / 100}%。
      </p>
      <table className="grid-bands">
        <thead><tr><th scope="col">档位</th><th scope="col">金额</th><th scope="col">累计</th><th scope="col">累计仓位</th><th scope="col">状态</th></tr></thead>
        <tbody>
          {data.bands.map((band) => (
            <tr key={band.drawdownPct} className={band.triggered ? 'band-triggered' : 'band-pending'}>
              <th scope="row">{band.drawdownPct}%</th>
              <td>{usd(band.amountCents)}</td>
              <td>{usd(band.cumulativeAmountCents)}</td>
              <td>{(band.cumulativePositionBps / 100).toFixed(2)}%</td>
              <td>{band.triggered ? '已触发' : '未触发'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="grid-notes">{data.notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </section>
  )
}


/**
 * Where the multiple sits in the company's own point-in-time history. Explicitly a
 * measurement: it does not feed the grid gates, and the panel says so, because a number
 * shown beside a recommendation is otherwise assumed to have produced it.
 */
function ValuationPanel({ data }: { data: ValuationPercentile | undefined }) {
  if (!data || data.status !== 'AVAILABLE') {
    return (
      <section className="single-stock-valuation valuation-absent" aria-labelledby="valuation-title">
        <header><h2 id="valuation-title">估值分位</h2><strong>不可用</strong></header>
        <p className="valuation-reason">{data?.reason ?? '未取到财报数据，无法计算估值分位。'}</p>
      </section>
    )
  }
  const percentile = data.percentile ?? 0
  const tone = percentile >= 80 ? 'rich' : percentile <= 20 ? 'cheap' : 'mid'
  return (
    <section className={`single-stock-valuation valuation-${tone}`} aria-labelledby="valuation-title">
      <header>
        <h2 id="valuation-title">估值分位</h2>
        <strong>{percentile}% 分位</strong>
      </header>
      <dl className="valuation-metrics">
        <div><dt>当前 PE</dt><dd>{data.currentPe}</dd></div>
        <div><dt>历史中位</dt><dd>{data.medianPe}</dd></div>
        <div><dt>历史区间</dt><dd>{data.minPe}–{data.maxPe}</dd></div>
        <div><dt>样本</dt><dd>{data.samples}</dd></div>
      </dl>
      <p className="valuation-note">
        与该公司自身历史相比，非跨公司比较。每个历史点只使用当日已提交的 EPS（point-in-time），
        重述不会改写过去的倍数；亏损年份跳过。
        <strong>仅作观察，不参与回撤网格的任何门禁。</strong>
      </p>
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
        <DrawdownDecompositionPanel data={data.drawdownDecomposition} />
        {mode === 'advanced' ? <FinancialSafetyPanel data={data.financialSafety} /> : null}
        {mode === 'advanced' ? <ValuationPanel data={data.valuation} /> : null}
        {mode === 'advanced' ? <DrawdownGridPanel data={data.drawdownGrid} /> : null}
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
