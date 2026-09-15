import { headlineWinRate } from './RadarScorecardPanel'
import type { RadarScorecardDto } from '../../api/radar'

export interface OpportunityRadarWorkspaceProps {
  /** Session the candidate data covers, in US market time. */
  readonly latestSessionDate: string
  readonly ruleVersion: string
  /** Trading days of rankings recorded so far. */
  readonly rankingSessions: number
  readonly newEntries: number
  readonly risingRanks: number
  readonly openCommitments: number
  readonly needsAttention: number
  readonly scorecard?: RadarScorecardDto | null
}

/**
 * The radar shell: what this page claims, stated before anything it shows.
 *
 * Two detectors previously occupied this space and both were retired rather than
 * hidden. The SEC clinical pipeline ingested 2,965 filings and produced zero candidates
 * because it never resolved Exhibit 99.1 — closed by its own Phase 1 stop condition. The
 * price-trend Shadow measured ~0 timing excess over 913 sessions, and did so on twenty
 * hand-picked semiconductors that are all still listed, so survivorship bias was helping
 * it. Their ledgers are kept; their cards are not, because a page showing two unvalidated
 * engines side by side invites the reader to treat agreement between them as evidence.
 *
 * The counters are all things that happened, never things that were judged: entries,
 * risers, holdings, and items awaiting a decision. The one slot a reader most wants —
 * a win rate — says "尚无已结算结果" until the outcome ledger has something, because a
 * number there is the single most load-bearing claim on the page and currently there is
 * nothing behind it.
 */
export function OpportunityRadarWorkspace(props: OpportunityRadarWorkspaceProps) {
  return (
    <section className="opportunity-radar" aria-labelledby="opportunity-radar-title">
      <header className="opportunity-radar-hero">
        <div>
          <h1 id="opportunity-radar-title">机会雷达</h1>
          <p>把当前市场按固定规则机械缩到更小的候选集。不挑选、不解读、不给金额。</p>
          <p className="opportunity-radar-data-time">
            行情截至 {props.latestSessionDate} 收盘 · 延迟约 15 分钟 · 收盘后更新
          </p>
        </div>
        <aside className="opportunity-rule-badge" aria-label="规则状态">
          <strong>{props.ruleVersion} · UNVALIDATED</strong>
          <span>固定规则自动排序，无人工挑选</span>
          <span>这份名单不表示这些股票会涨，也不表示该规则已被证明有优势。</span>
        </aside>
      </header>

      <dl className="radar-kpis" aria-label="今日计数">
        <div><dt>新入榜</dt><dd>{props.newEntries}</dd></div>
        <div><dt>排名上升</dt><dd>{props.risingRanks}</dd></div>
        <div><dt>持仓中</dt><dd>{props.openCommitments}</dd></div>
        <div className={props.needsAttention > 0 ? 'is-attention' : undefined}>
          <dt>需要处理</dt><dd>{props.needsAttention}</dd>
        </div>
        <div className="radar-kpi-winrate">
          <dt>跟踪胜率</dt>
          <dd>{props.scorecard ? headlineWinRate(props.scorecard.capture) : '尚无已结算结果'}</dd>
          <span>已记录 {props.rankingSessions} 个交易日</span>
        </div>
      </dl>
    </section>
  )
}
