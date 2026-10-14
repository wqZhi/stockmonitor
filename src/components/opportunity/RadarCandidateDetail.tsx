import { RadarPriceChart } from './RadarPriceChart'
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
 * The centre and right panes: why this symbol is here, and what was never looked at.
 *
 * Every cell is either a reading the system computed or an explicit "未接入".
 *
 * Two substitutions are deliberate. The title asks "它为什么在这张名单上" rather than
 * "为什么这是一个机会" — the second needs a view on the business, the industry and the
 * price paid, and none of those inputs exist. And the score ring shows a momentum
 * percentile within the ranked pool rather than a 0–100 composite: the composite would
 * need weights across five dimensions, four of which have no data.
 *
 * The gate readings used to be repeated here as four tiles. They are already in the
 * sidebar with their pool percentiles, which is the stronger presentation, so the same
 * numbers appeared three times on one screen — row, tiles, sidebar. Only the sidebar
 * copy remains. The tab strip went with them: once the "数据边界" tab's contents proved
 * identical to the sidebar's unwired list, one tab was left, and a one-tab strip is
 * furniture.
 */
const UNWIRED: readonly (readonly [string, string])[] = [
  ['分析师目标价', '未接入（付费数据）'],
  ['盈利预期修正', '未接入（付费数据）'],
  ['行业供需与库存', '未接入'],
  ['事件催化', '未接入（SEC 临床线已关闭）'],
  ['估值分位', '在全面分析中作展示项，不进任何门禁'],
  ['相关主题', '未接入'],
]

export function RadarCandidateDetail(props: RadarCandidateDetailProps) {
  if (props.error) {
    return (
      <div className="radar-detail-panes">
        <div className="opportunity-state opportunity-state-error" role="alert">
          <strong>读取候选详情失败</strong><span>{props.error}</span>
        </div>
      </div>
    )
  }
  if (props.loading && !props.detail) {
    return (
      <div className="radar-detail-panes">
        <div className="opportunity-state" role="status"><strong>正在读取</strong></div>
      </div>
    )
  }
  if (!props.detail) {
    return (
      <div className="radar-detail-panes">
        <div className="radar-detail radar-detail-empty">
          <p>从左侧选一条候选，这里显示它为什么在名单上，以及系统看不见的部分。</p>
        </div>
      </div>
    )
  }

  const { candidate, history, percentiles, poolSize, closes } = props.detail
  const momentumPercentile = percentiles.find((entry) => entry.dimension === 'momentum12_1')?.percentile ?? 0

  return (
    <div className="radar-detail-panes">
      <section className="radar-detail" aria-label={`${candidate.symbol} 候选详情`}>
        <header>
          <div className="radar-detail-identity">
            <span className="radar-monogram" aria-hidden="true">{candidate.symbol.slice(0, 2)}</span>
            <div>
              <h3>{candidate.symbol}</h3>
              {candidate.companyName && <p>{candidate.companyName}</p>}
            </div>
          </div>
          <div className="radar-detail-price">
            <strong>{candidate.closePrice.toFixed(2)}</strong>
            <span>{history.at(-1)?.sessionDate ?? ''} 收盘 · 延迟 15 分钟</span>
          </div>
        </header>

        <section className="radar-detail-why">
          <h4>它为什么在这张名单上</h4>
          <ul className="radar-detail-gates">
            <li>流动性、趋势完好、非跳变主导三道门禁全部通过</li>
            <li>排序依据：12 个月涨幅 ÷ 年化波动 = {(candidate.momentum12_1 / candidate.annualVolatility).toFixed(1)}</li>
          </ul>
          {candidate.return63 < 0 && (
            <p className="radar-detail-contradiction">
              <strong>但最近一个季度在回落：63 日涨幅 {pct(candidate.return63)}。</strong>
              排序用的 12-1 动量计入的是一年前起算的涨幅，已经走完的行情仍会排在前面。
            </p>
          )}
        </section>

        <RadarPriceChart closes={closes} symbol={candidate.symbol} />

        <footer className="radar-detail-actions">
          <button type="button" onClick={() => props.onRecordCommitment(candidate)}>＋ 加入模拟盘</button>
          <button type="button" className="secondary-button" onClick={() => props.onOpenFullAnalysis(candidate.symbol)}>查看完整分析 →</button>
          <button type="button" className="secondary-button" onClick={() => props.onIgnore(candidate.symbol)}>忽略</button>
        </footer>
      </section>

      <aside className="radar-sidebar" aria-label={`${candidate.symbol} 读数与关键信息`}>
        <section className="radar-sidebar-ring">
          <h4>动量分位</h4>
          <Ring value={momentumPercentile} />
          <p>在同场次 {poolSize} 只通过门禁的候选里的位置。<strong>不是综合评分</strong>——综合分需要五个维度的权重，其中四个没有数据。</p>
        </section>

        <section className="radar-sidebar-bars">
          <h4>各项读数与池内分位</h4>
          <dl>
            {percentiles.map((entry) => (
              <div key={entry.dimension}>
                <dt>{entry.label}</dt>
                <dd>
                  <span className="radar-bar" aria-hidden="true">
                    <i style={{ width: `${entry.percentile}%` }} />
                  </span>
                  <small>{formatDimension(entry.dimension, entry.value)}</small>
                  <b>{entry.percentile}</b>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="radar-sidebar-info">
          <h4>关键信息</h4>
          <dl>
            <div><dt>名次</dt><dd>#{candidate.rank} / {poolSize}</dd></div>
            <div><dt>名次变化</dt><dd>{candidate.previousRank === null ? '新入榜' : `#${candidate.previousRank} → #${candidate.rank}`}</dd></div>
            <div><dt>入榜时长</dt><dd>{candidate.sessionsOnList} 个交易日</dd></div>
            <div><dt>年化波动</dt><dd>{pct(candidate.annualVolatility)}</dd></div>
            {UNWIRED.map(([label, value]) => (
              <div key={label} className="is-unwired"><dt>{label}</dt><dd>{value}</dd></div>
            ))}
          </dl>
        </section>
      </aside>
    </div>
  )
}

/** A ring at the requested position, showing a real percentile rather than a composite. */
function Ring({ value }: { readonly value: number }) {
  const radius = 42
  const circumference = 2 * Math.PI * radius
  return (
    <div className="radar-ring">
      <svg viewBox="0 0 100 100" role="img" aria-label={`动量分位 ${value}`}>
        <circle cx="50" cy="50" r={radius} fill="none" stroke="#e8edf4" strokeWidth="9" />
        <circle cx="50" cy="50" r={radius} fill="none" stroke="#2f8f5b" strokeWidth="9"
          strokeLinecap="round" strokeDasharray={`${(value / 100) * circumference} ${circumference}`}
          transform="rotate(-90 50 50)" />
      </svg>
      <span><strong>{value}</strong><small>分位</small></span>
    </div>
  )
}

function formatDimension(dimension: string, value: number): string {
  if (dimension === 'advUsd') return `$${(value / 1e6).toFixed(0)}M`
  return pct(value)
}

function pct(value: number): string {
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(0)}%`
}
