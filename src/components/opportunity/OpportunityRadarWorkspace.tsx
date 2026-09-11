export interface OpportunityRadarWorkspaceProps {
  /** Session the candidate data covers, in US market time. */
  readonly latestSessionDate: string
  readonly ruleVersion: string
  /** Forward outcomes settled so far, against the threshold below which nothing is claimed. */
  readonly forwardSamples: number
  readonly forwardSampleThreshold: number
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
 * What remains states its own standing up front. `rank-v1` has no forward samples, and a
 * page that ranks stocks without saying so would be read as a recommendation whatever the
 * footnote said.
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
          <span>前向样本 {props.forwardSamples}/{props.forwardSampleThreshold}</span>
          <span>这份名单不表示这些股票会涨，也不表示该规则已被证明有优势。</span>
        </aside>
      </header>
    </section>
  )
}
