import { useEffect, useState, type ReactNode } from 'react'

import type { RadarCandidateDto, RadarCandidateListDto } from '../../api/radar'

export type CandidateFilter = 'CHANGED' | 'ALL' | 'NEW' | 'RISING' | 'QUARTER_UP'

export interface RadarCandidateListProps {
  readonly data?: RadarCandidateListDto
  readonly loading: boolean
  readonly error?: string
  readonly onRefresh: () => void
  /** Pre-fills the commitment form with this candidate's symbol and close. */
  readonly onRecordCommitment: (candidate: RadarCandidateDto) => void
  readonly onOpenFullAnalysis: (symbol: string) => void
  readonly ignoredSymbols: readonly string[]
  readonly onIgnore: (symbol: string) => void
  readonly selectedSymbol?: string
  readonly onSelect: (symbol: string) => void
  /** Rendered in the right pane; supplied by the caller so this file stays presentational. */
  readonly detailPane?: ReactNode
}

const EXCLUSION_LABELS: Readonly<Record<string, string>> = {
  TREND_NOT_INTACT: '趋势不完好',
  JUMP_DRIVEN: '跳变主导',
  INSUFFICIENT_HISTORY: '历史不足',
  VOLATILITY_FLOOR: '波动率塌缩',
  CORPORATE_ACTION_ARTIFACT: '复权缺陷',
  ILLIQUID: '流动性不足',
  BAD_PRICE_DATA: '价格数据缺失',
}

export function filterCandidates(
  candidates: readonly RadarCandidateDto[],
  filter: CandidateFilter,
  ignored: readonly string[],
): readonly RadarCandidateDto[] {
  const hidden = new Set(ignored.map((symbol) => symbol.toUpperCase()))
  return candidates.filter((candidate) => {
    if (hidden.has(candidate.symbol.toUpperCase())) return false
    if (filter === 'NEW') return candidate.previousRank === null
    if (filter === 'RISING') return candidate.previousRank !== null && candidate.previousRank > candidate.rank
    if (filter === 'QUARTER_UP') return candidate.return63 > 0
    // 默认视图：今天变了的（新入榜 ∪ 排名上升）。「今天没有新变化」是事实，
    // 不是质量判断——这是「宁缺毋滥」唯一不需要拍阈值就能实现的版本。
    if (filter === 'CHANGED') {
      return candidate.previousRank === null || candidate.previousRank > candidate.rank
    }
    return true
  })
}

/**
 * Today's candidate list.
 *
 * Shows the funnel above the names. Twenty-five tickers on their own are just a shorter
 * feed; what makes the list worth acting on is knowing what was filtered out and by which
 * rule, because that is the part that licenses ignoring everything else.
 *
 * Defaults to what changed today rather than to the whole list. The full list is nearly
 * the same two dozen names every morning, and a page that shows them again each day
 * trains the reader to stop looking. "Nothing entered and nothing rose" is a fact about
 * today, not a quality judgement, which makes it the one form of 宁缺毋滥 that needs no
 * invented threshold.
 *
 * There is no interpretation column. Six auditable numbers per row is the whole claim —
 * a sentence like "suitable for observation rather than chasing" would be advice the
 * system has no evidence for, and would read as more certain than the numbers behind it.
 *
 * A negative 63-day return is highlighted rather than filtered. Twelve-one momentum
 * credits a move that may have ended months ago, so the largest scores cluster at the
 * top precisely when the move is over — today four of the first nine ranks are down over
 * the quarter. Excluding them would also drop SNDK and MU, which are the shape of
 * opportunity this list exists to find, so the contradiction between the two numbers is
 * made visible instead, and the reader can cut the list themselves with the filter.
 */
export function RadarCandidateList(props: RadarCandidateListProps) {
  const [filter, setFilter] = useState<CandidateFilter>('CHANGED')
  const snapshot = props.data?.snapshot

  // 自动选中当前筛选下的第一条。放在这里而不是 hook 里，因为只有这个组件知道筛选
  // 之后可见的是哪些——否则详情栏会显示一个列表里根本看不到的标的。
  const firstVisible = snapshot
    ? filterCandidates(snapshot.candidates, filter, props.ignoredSymbols)[0]?.symbol
    : undefined
  const { selectedSymbol, onSelect } = props
  useEffect(() => {
    if (!firstVisible || selectedSymbol !== undefined) return
    onSelect(firstVisible)
  }, [firstVisible, selectedSymbol, onSelect])

  if (props.error) {
    return (
      <section className="radar-candidates" aria-labelledby="radar-candidates-title">
        <h2 id="radar-candidates-title">今日候选</h2>
        <div className="opportunity-state opportunity-state-error" role="alert">
          <strong>候选名单读取失败</strong><span>{props.error}</span>
          <button type="button" onClick={props.onRefresh}>重新加载</button>
        </div>
      </section>
    )
  }

  if (props.loading && !snapshot) {
    return (
      <section className="radar-candidates" aria-labelledby="radar-candidates-title">
        <h2 id="radar-candidates-title">今日候选</h2>
        <div className="opportunity-state" role="status"><strong>正在读取候选名单</strong></div>
      </section>
    )
  }

  if (!snapshot) {
    return (
      <section className="radar-candidates" aria-labelledby="radar-candidates-title">
        <h2 id="radar-candidates-title">今日候选</h2>
        <div className="opportunity-state opportunity-state-warn" role="status">
          <strong>每日排名从未成功运行过</strong>
          <span>现在不能把「没有名单」理解成「今天没有符合规则的股票」。运行 npm run radar:rank 或等待收盘后自动运行。</span>
        </div>
      </section>
    )
  }

  const visible = filterCandidates(snapshot.candidates, filter, props.ignoredSymbols)
  const newCount = filterCandidates(snapshot.candidates, 'NEW', props.ignoredSymbols).length
  const risingCount = filterCandidates(snapshot.candidates, 'RISING', props.ignoredSymbols).length
  const quarterUpCount = filterCandidates(snapshot.candidates, 'QUARTER_UP', props.ignoredSymbols).length
  const changedCount = filterCandidates(snapshot.candidates, 'CHANGED', props.ignoredSymbols).length
  const fadingCount = visible.filter((candidate) => candidate.return63 < 0).length
  const excludedTotal = Object.values(snapshot.exclusionCounts).reduce((sum, count) => sum + count, 0)

  return (
    <section className="radar-candidates" aria-labelledby="radar-candidates-title">
      <header className="opportunity-section-heading">
        <div>
          <h2 id="radar-candidates-title">今日候选</h2>
          <p>{snapshot.sessionDate} 收盘 · {snapshot.ruleVersion} · 前向样本 {props.data?.forwardSessions ?? 0} 个交易日</p>
        </div>
        <button type="button" className="secondary-button" onClick={props.onRefresh} disabled={props.loading}>刷新</button>
      </header>

      <p className="radar-candidate-funnel">
        {snapshot.universeSize.toLocaleString()} 只普通股 → {snapshot.liquidSize.toLocaleString()} 只流动性合格
        → 剔除 {excludedTotal.toLocaleString()}（
        {Object.entries(snapshot.exclusionCounts)
          .sort(([, left], [, right]) => right - left)
          .map(([reason, count]) => `${EXCLUSION_LABELS[reason] ?? reason} ${count}`)
          .join(' · ')}
        ）→ {snapshot.scoredSize} 只可评分
      </p>

      <nav className="radar-lane-tabs" aria-label="机会线">
        <button type="button" aria-pressed>近期机会</button>
        <button type="button" disabled title="需要行业数据与估值锚，均未接入">
          长期大机会 · 未实现
        </button>
      </nav>

      <nav className="radar-candidate-filters" aria-label="候选筛选">
        <button type="button" aria-pressed={filter === 'CHANGED'} onClick={() => setFilter('CHANGED')}>今天变了 {changedCount}</button>
        <button type="button" aria-pressed={filter === 'NEW'} onClick={() => setFilter('NEW')}>新入榜 {newCount}</button>
        <button type="button" aria-pressed={filter === 'RISING'} onClick={() => setFilter('RISING')}>排名上升 {risingCount}</button>
        <button type="button" aria-pressed={filter === 'QUARTER_UP'} onClick={() => setFilter('QUARTER_UP')}>季度仍在涨 {quarterUpCount}</button>
        <button type="button" aria-pressed={filter === 'ALL'} onClick={() => setFilter('ALL')}>全部 {snapshot.scoredSize}</button>
      </nav>
      {fadingCount > 0 && (
        <p className="radar-candidate-note">
          {fadingCount} 只候选最近一个季度在回落（63 日涨幅为负，下方标黄）。
          12-1 动量计入的是一年前起算的涨幅，因此已经走完的行情仍可能排在前面——
          这不是规则出错，是这个因子的定义如此。
        </p>
      )}

      {visible.length === 0 ? (
        <div className="opportunity-state" role="status">
          {filter === 'CHANGED' ? (
            <>
              <strong>今天没有新入榜，也没有排名上升</strong>
              <span>
                这是事实，不是筛选出了问题——名单没有变化的日子，最正确的结果就是
                保持现有仓位、继续持有现金。完整的 {snapshot.scoredSize} 条在「全部」里。
              </span>
            </>
          ) : (
            <>
              <strong>这个筛选下没有候选</strong>
              <span>换一个筛选看看。</span>
            </>
          )}
        </div>
      ) : (
        <div className="radar-candidate-split">
        <ul className="radar-candidate-list">
          {visible.map((candidate) => (
            <li
              key={candidate.symbol}
              className={`radar-candidate-row${candidate.symbol === props.selectedSymbol ? ' is-selected' : ''}`}
            >
              <button
                type="button"
                className="radar-candidate-select"
                aria-pressed={candidate.symbol === props.selectedSymbol}
                onClick={() => props.onSelect(candidate.symbol)}
              >
                <span className="radar-candidate-rank">{candidate.rank}</span>
                <span className="radar-candidate-identity">
                  <strong>{candidate.symbol}</strong>
                  {/* 名称缺失就不渲染这一行：代码本身是身份，没人会以为名字被「量」过，
                      而 25 行都写「名称未记录」只是噪声。 */}
                  {candidate.companyName && <small>{candidate.companyName}</small>}
                  <small>{rankMoveLabel(candidate)} · 入榜 {candidate.sessionsOnList} 个交易日</small>
                </span>
              </button>
              <dl className="radar-candidate-metrics">
                <div><dt>12-1 动量</dt><dd>{percent(candidate.momentum12_1)}</dd></div>
                <div className={candidate.return63 < 0 ? 'is-fading' : undefined}>
                  <dt>63 日涨幅</dt>
                  <dd title={candidate.return63 < 0 ? '最近一个季度在回落；12-1 动量来自更早的行情' : undefined}>
                    {percent(candidate.return63)}
                    {candidate.return63 < 0 && <span className="sr-only">（最近一个季度在回落）</span>}
                  </dd>
                </div>
                <div><dt>距 50 日均线</dt><dd>{percent(candidate.distanceToSma)}</dd></div>
                <div><dt>去跳变涨幅</dt><dd>{percent(candidate.returnExTopDays)}</dd></div>
                <div><dt>年化波动</dt><dd>{percent(candidate.annualVolatility)}</dd></div>
                <div><dt>20 日成交额</dt><dd>${(candidate.advUsd / 1e6).toFixed(0)}M</dd></div>
              </dl>
              <div className="radar-candidate-actions">
                <button type="button" onClick={() => props.onRecordCommitment(candidate)}>记录承诺</button>
                <button type="button" className="secondary-button" onClick={() => props.onOpenFullAnalysis(candidate.symbol)}>全面分析</button>
                <button type="button" className="secondary-button" onClick={() => props.onIgnore(candidate.symbol)}>忽略</button>
              </div>
            </li>
          ))}
        </ul>
        {props.detailPane}
        </div>
      )}

      <p className="radar-candidate-boundary">{props.data?.researchBoundary}</p>
      <p className="radar-candidate-boundary">
        本页给出的是<strong>值得研究</strong>的候选，不是值得投入资金的结论。
        「买谁」在这里，「为什么」在全面分析，「买多少、怎么分批」在个性化决策。
      </p>
    </section>
  )
}

export function rankMoveLabel(candidate: RadarCandidateDto): string {
  if (candidate.previousRank === null) return '新入榜'
  if (candidate.previousRank === candidate.rank) return `名次持平 #${candidate.rank}`
  return `#${candidate.previousRank} → #${candidate.rank}`
}

function percent(value: number): string {
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(0)}%`
}
