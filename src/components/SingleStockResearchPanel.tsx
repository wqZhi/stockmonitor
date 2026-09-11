import type {
  ResearchSummary,
  SingleStockResearch,
  SingleStockResearchOutcome,
  SingleStockResearchRegime,
  SingleStockResearchStats,
} from '../api/singleStockResearch'

interface SingleStockResearchPanelProps {
  readonly symbol: string
  readonly mode: 'quick' | 'advanced'
  readonly data?: SingleStockResearch
  readonly loading: boolean
  readonly error?: string
  readonly isHistorical: boolean
  readonly onRefresh: () => Promise<unknown>
}

const regimeLabels: Readonly<Record<SingleStockResearchRegime, string>> = {
  UPTREND: '上涨趋势',
  DOWNTREND: '下跌趋势',
  RANGE_BOUND: '区间震荡',
  HIGH_VOL_RISK_OFF: '高波动避险',
  LOW_VOL_CROWDED: '低波动拥挤',
  EVENT_WINDOW: '事件窗口',
  UNCERTAIN: '状态不确定',
}

function formatPercent(value: number) {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function Progress({ data }: { readonly data: SingleStockResearch }) {
  return (
    <div className="single-stock-research-progress" aria-label="前向验证进度">
      <div><span>观察样本</span><strong>{data.coverage.observations}</strong></div>
      <div><span>5 日成熟</span><strong>{data.coverage.matured5d}</strong><small>{data.coverage.pending5d} 待成熟</small></div>
      <div><span>20 日成熟</span><strong>{data.coverage.matured20d}</strong><small>{data.coverage.pending20d} 待成熟</small></div>
      <div><span>验证状态</span><strong>研究中</strong><small>规则未验证</small></div>
    </div>
  )
}

function Outcome({ label, value }: { readonly label: string; readonly value: SingleStockResearchOutcome | null }) {
  if (!value) return <div className="research-outcome is-pending"><span>{label}</span><strong>待成熟</strong><small>等待完整交易日</small></div>
  return (
    <div className="research-outcome">
      <span>{label}</span>
      <dl>
        <div><dt>股票收益</dt><dd>{formatPercent(value.stockReturnPct)}</dd></div>
        <div><dt>SPY 收益</dt><dd>{formatPercent(value.spyReturnPct)}</dd></div>
        <div><dt>超额收益</dt><dd>{formatPercent(value.excessReturnPct)}</dd></div>
      </dl>
    </div>
  )
}

function LatestObservation({ data }: { readonly data: SingleStockResearch }) {
  const latest = data.latestObservations[0]
  if (!latest) return <div className="single-stock-research-empty"><strong>研究采集已就绪</strong><span>尚无观察样本；首次成功采集后会开始计算前向结果。</span></div>
  return (
    <section className="single-stock-research-lifecycle" aria-labelledby="research-lifecycle-title">
      <div className="single-stock-research-heading">
        <div><h3 id="research-lifecycle-title">观察 → 5 日 → 20 日</h3><span>{latest.observedSessionDate} · {regimeLabels[latest.regime.name]} · 置信度 {latest.regime.confidence}</span></div>
        <strong>研究中</strong>
      </div>
      <div className="research-lifecycle-grid">
        <div className="research-observation"><span>观察</span><strong>{latest.metrics.stockClose.toFixed(2)}</strong><small>SPY {latest.metrics.spyClose.toFixed(2)} · 相对强弱 {formatPercent(latest.metrics.relativeStrength20dPct)}</small></div>
        <Outcome label="5 日结果" value={latest.outcomes['5d']} />
        <Outcome label="20 日结果" value={latest.outcomes['20d']} />
      </div>
    </section>
  )
}

function Stats({ value }: { readonly value: SingleStockResearchStats }) {
  return (
    <dl className="research-stats">
      <div><dt>平均股票收益</dt><dd>{formatPercent(value.meanStockReturnPct)}</dd></div>
      <div><dt>中位股票收益</dt><dd>{formatPercent(value.medianStockReturnPct)}</dd></div>
      <div><dt>正收益比例</dt><dd>{value.positiveReturnRatePct.toFixed(1)}%</dd></div>
      <div><dt>平均 SPY 收益</dt><dd>{formatPercent(value.meanSpyReturnPct)}</dd></div>
      <div><dt>平均超额</dt><dd>{formatPercent(value.meanExcessReturnPct)}</dd></div>
    </dl>
  )
}

function SummaryBody({ summary }: { readonly summary: ResearchSummary }) {
  return summary.displayStatus === 'DESCRIPTIVE'
    ? <Stats value={summary.stats} />
    : <p>样本少于 20，仅显示数量；继续研究中。</p>
}

function AdvancedSummaries({ data }: { readonly data: SingleStockResearch }) {
  return (
    <div className="single-stock-research-summaries">
      <section aria-labelledby="research-horizons-title">
        <h3 id="research-horizons-title">前向期限汇总</h3>
        <div>{data.summaries.horizons.length > 0 ? data.summaries.horizons.map((summary) => <article key={summary.horizon}><header><strong>{summary.horizon === '5d' ? '5 日' : '20 日'}</strong><span>{summary.sampleCount} 个成熟样本 · {summary.displayStatus === 'DESCRIPTIVE' ? '描述性统计' : '研究中'}</span></header><SummaryBody summary={summary} /></article>) : <p className="research-no-groups">暂无成熟期限样本，研究中。</p>}</div>
      </section>
      <section aria-labelledby="research-regimes-title">
        <h3 id="research-regimes-title">Regime 分层</h3>
        <div>{data.summaries.regimes.length > 0 ? data.summaries.regimes.map((summary) => <article key={`${summary.regime}-${summary.horizon}`}><header><strong>{regimeLabels[summary.regime]} · {summary.horizon}</strong><span>{summary.sampleCount} 个样本</span></header><SummaryBody summary={summary} /></article>) : <p className="research-no-groups">暂无可分层样本，研究中。</p>}</div>
      </section>
      <section aria-labelledby="research-sensitivity-title">
        <h3 id="research-sensitivity-title">参数敏感性</h3>
        <div>{data.summaries.sensitivity.length > 0 ? data.summaries.sensitivity.map((summary) => <article key={`${summary.cohort}-${summary.horizon}`}><header><strong>{summary.label} · {summary.horizon}</strong><span>{summary.sampleCount} 个样本</span></header><SummaryBody summary={summary} /></article>) : <p className="research-no-groups">预注册分组已就绪，尚无可展示样本。</p>}</div>
      </section>
    </div>
  )
}

export function SingleStockResearchPanel(props: SingleStockResearchPanelProps) {
  const { symbol, mode, data, loading, error, isHistorical, onRefresh } = props
  return (
    <section className={`single-stock-research ${mode === 'quick' ? 'is-quick' : ''}`} aria-labelledby="single-stock-research-title" aria-busy={loading}>
      <div className="single-stock-research-heading">
        <div><h2 id="single-stock-research-title">前向验证进度</h2><span>{symbol} · 收盘到收盘调整口径 · 规则未验证</span></div>
        <strong>研究中</strong>
      </div>
      <p className="single-stock-research-boundary">前向结果用于验证观察指标的描述价值；每日样本可能重叠，仅为描述性统计，不代表因果关系或买卖结论。</p>
      {error ? <div className="single-stock-research-error" role="alert"><div><strong>{isHistorical ? '暂时无法更新，继续显示历史研究' : '单股研究暂不可用'}</strong><span>{error}</span></div><button type="button" onClick={() => void onRefresh()}>重新读取研究</button></div> : null}
      {!data && loading ? <div className="single-stock-research-state" role="status">正在读取 {symbol} 的前向研究进度…</div> : null}
      {!data && !loading && !error ? <div className="single-stock-research-state" role="status">研究采集已就绪，尚无观察样本；研究中。</div> : null}
      {data ? <>
        {isHistorical ? <div className="single-stock-research-history" role="status">历史研究 · 当前刷新失败，以下数据可能已过期。</div> : null}
        <Progress data={data} />
        {mode === 'advanced' ? <><LatestObservation data={data} /><AdvancedSummaries data={data} /></> : null}
        <footer><span>规则 {data.ruleVersion}</span><span>方法 {data.methodVersion}</span></footer>
      </> : null}
    </section>
  )
}

