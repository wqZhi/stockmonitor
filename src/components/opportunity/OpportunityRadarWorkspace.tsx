import type { RadarScorecardDto } from '../../api/radar'

export interface OpportunityRadarWorkspaceProps {
  readonly ruleVersion: string
  readonly openCommitments: number
  readonly needsAttention: number
  readonly scorecard?: RadarScorecardDto | null
}

/**
 * The page's standing claim, stated once, plus the two counters nothing else shows.
 *
 * Previously this shell carried a title, a tagline, a data-time line and five counters.
 * Almost all of it was said again elsewhere: the workspace name is already highlighted in
 * the navigation, the update cadence is in the header bar, the session date is in the
 * candidate header, and 新入榜 / 排名上升 are the filter chips verbatim — which are also
 * clickable, so the counters were the strictly worse copy.
 *
 * The disclaimer used to appear in six places across this page. Repeating it turned it
 * into wallpaper; it now lives here and in one spot beside the score ring, where it
 * explains a specific number rather than restating a general caveat.
 */
export function OpportunityRadarWorkspace(props: OpportunityRadarWorkspaceProps) {
  return (
    <section className="opportunity-radar" aria-labelledby="opportunity-radar-title">
      <aside className="opportunity-rule-badge" aria-label="规则状态" id="opportunity-radar-title">
        <strong>{props.ruleVersion} · UNVALIDATED</strong>
        <span>固定规则自动排序，无人工挑选</span>
        <span>这份名单不表示这些股票会涨，也不表示该规则已被证明有优势。</span>
      </aside>

      <dl className="radar-kpis" aria-label="持仓计数">
        <div><dt>持仓中</dt><dd>{props.openCommitments}</dd></div>
        <div className={props.needsAttention > 0 ? 'is-attention' : undefined}>
          <dt>需要处理</dt><dd>{props.needsAttention}</dd>
        </div>
      </dl>
    </section>
  )
}
