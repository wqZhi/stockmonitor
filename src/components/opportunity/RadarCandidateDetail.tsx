import type { RadarCandidateDetailDto, RadarCandidateDto } from '../../api/radar'

export interface RadarCandidateDetailProps {
  readonly detail?: RadarCandidateDetailDto
  readonly loading: boolean
  readonly error?: string
  readonly onRecordCommitment: (candidate: RadarCandidateDto) => void
  readonly onOpenFullAnalysis: (symbol: string) => void
  readonly onIgnore: (symbol: string) => void
}

/**
 * Why this symbol is on the list, and what the system has not looked at.
 *
 * Deliberately titled "为什么它在这张名单上" rather than "为什么这是一个机会". The second
 * question needs a view on the business, the industry and the price paid; this page has
 * none of those inputs, so answering it would mean composing a plausible sentence from
 * nothing — the one thing the roadmap's first principle forbids.
 *
 * The unwired dimensions are listed rather than hidden. Concealing them leaves a page
 * that looks complete, and a reader would reasonably assume all five were weighed. Shown,
 * the single most useful fact about today's list is visible immediately: it passed a price
 * screen and nothing else.
 */
const UNWIRED: readonly (readonly [string, string])[] = [
  ['分析师目标价', '未接入（付费数据）'],
  ['盈利预期修正', '未接入（付费数据）'],
  ['行业供需与库存', '未接入'],
  ['事件催化', '未接入（SEC 临床线 2026-09-11 已按停止条件关闭）'],
  ['估值分位', '仅在全面分析中作展示项，不进任何门禁'],
]

export function RadarCandidateDetail(props: RadarCandidateDetailProps) {
  if (props.error) {
    return (
      <aside className="radar-detail" aria-label="候选详情">
        <div className="opportunity-state opportunity-state-error" role="alert">
          <strong>读取候选详情失败</strong><span>{props.error}</span>
        </div>
      </aside>
    )
  }
  if (props.loading && !props.detail) {
    return (
      <aside className="radar-detail" aria-label="候选详情">
        <div className="opportunity-state" role="status"><strong>正在读取</strong></div>
      </aside>
    )
  }
  if (!props.detail) {
    return (
      <aside className="radar-detail radar-detail-empty" aria-label="候选详情">
        <p>从左侧选一条候选，这里显示它为什么在名单上，以及系统看不见的部分。</p>
      </aside>
    )
  }

  const { candidate, history } = props.detail
  const closes = history.map((point) => point.closePrice)
  return (
    <aside className="radar-detail" aria-label={`${candidate.symbol} 候选详情`}>
      <header>
        <div>
          <h3>{candidate.symbol}</h3>
          {candidate.companyName && <p>{candidate.companyName}</p>}
        </div>
        <div className="radar-detail-price">
          <strong>{candidate.closePrice.toFixed(2)}</strong>
          <span>{history.at(-1)?.sessionDate ?? ''} 收盘</span>
        </div>
      </header>

      {closes.length >= 2 && <Sparkline closes={closes} label={`${candidate.symbol} 已记录场次收盘`} />}

      <section>
        <h4>它为什么在这张名单上</h4>
        <ul className="radar-detail-gates">
          <li>流动性：20 日成交额 ${(candidate.advUsd / 1e6).toFixed(0)}M，通过 $50M 门槛</li>
          <li>趋势完好：收盘高于 50 日均线 {pct(candidate.distanceToSma)}</li>
          <li>非跳变主导：去掉最大 3 个单日后仍上涨 {pct(candidate.returnExTopDays)}</li>
          <li>排序依据：12 个月涨幅 ÷ 年化波动 = {(candidate.momentum12_1 / candidate.annualVolatility).toFixed(1)}</li>
        </ul>
        {candidate.return63 < 0 && (
          <p className="radar-detail-contradiction">
            <strong>但最近一个季度在回落：63 日涨幅 {pct(candidate.return63)}。</strong>
            排序用的 12-1 动量计入的是一年前起算的涨幅，已经走完的行情仍会排在前面。
          </p>
        )}
        <p className="radar-detail-boundary">
          以上是固定规则的机械输出，不是判断。系统未评估该公司的业务、行业地位或估值。
        </p>
      </section>

      <section>
        <h4>名次变化</h4>
        <p className="radar-detail-rank">
          {candidate.previousRank === null
            ? `新入榜，当前第 ${candidate.rank} 名`
            : `上一场第 ${candidate.previousRank} 名 → 当前第 ${candidate.rank} 名`}
          {' · '}已入榜 {candidate.sessionsOnList} 个交易日
        </p>
      </section>

      <section>
        <h4>系统看不见的部分</h4>
        <dl className="radar-detail-unwired">
          {UNWIRED.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
      </section>

      <footer className="radar-detail-actions">
        <button type="button" onClick={() => props.onRecordCommitment(candidate)}>加入模拟盘</button>
        <button type="button" className="secondary-button" onClick={() => props.onOpenFullAnalysis(candidate.symbol)}>全面分析</button>
        <button type="button" className="secondary-button" onClick={() => props.onIgnore(candidate.symbol)}>忽略</button>
      </footer>
    </aside>
  )
}

/**
 * Closes of the sessions this symbol has been recorded on — not a price chart.
 *
 * The x-axis is recorded sessions, which is a handful of points at present and skips any
 * day the ranking did not run. Labelled as such rather than as a price history, because a
 * gap-free line drawn from four points would imply continuity the data does not have.
 */
function Sparkline({ closes, label }: { readonly closes: readonly number[]; readonly label: string }) {
  const min = Math.min(...closes)
  const max = Math.max(...closes)
  const span = max - min || 1
  const points = closes.map((close, index) => {
    const x = (index / (closes.length - 1)) * 100
    const y = 30 - ((close - min) / span) * 28
    return `${x.toFixed(2)},${y.toFixed(2)}`
  }).join(' ')
  const change = (closes[closes.length - 1] / closes[0] - 1) * 100
  return (
    <figure className="radar-detail-spark">
      <svg viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label={label}>
        <polyline points={points} fill="none" stroke={change >= 0 ? '#2f8f5b' : '#b5504a'} strokeWidth="1.4" />
      </svg>
      <figcaption>
        已记录 {closes.length} 个场次 · {pct(change / 100)}
        <small>横轴是名单记录过的交易日，不是连续行情</small>
      </figcaption>
    </figure>
  )
}

function pct(value: number): string {
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(0)}%`
}
