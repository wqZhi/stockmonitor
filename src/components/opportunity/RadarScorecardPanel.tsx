import type {
  RadarCaptureScorecardDto, RadarCohortStatsDto, RadarHorizonScorecardDto, RadarScorecardDto,
} from '../../api/radar'

export interface RadarScorecardPanelProps {
  readonly scorecard?: RadarScorecardDto | null
  readonly rankingSessions: number
}

/**
 * The two scorecards, and what they are not yet entitled to claim.
 *
 * Every empty cell renders as an em dash rather than a zero. "0% 胜率" and "还没有结果"
 * are different statements and the second one is the true one here; a zero in a win-rate
 * column would be read as a measured failure instead of an unmeasured quantity.
 *
 * The sample count sits next to every figure because rows are not observations. Two
 * hundred candidates settled from one session moved with the same market, so the honest
 * unit is the non-overlapping period — and the panel says so in words, not only in a
 * number, because a reader who does not know that will divide 2,784 by nothing and
 * conclude the rule has been tested.
 */
export function RadarScorecardPanel(props: RadarScorecardPanelProps) {
  const scorecard = props.scorecard
  if (!scorecard) {
    return (
      <details className="radar-scorecard">
        <summary>成绩单 · 尚无数据</summary>
        <p className="radar-scorecard-empty">
          前向结果账本还没有任何记录。名单每个交易日落库一次，结算随之开始；
          在此之前无法给出任何胜率。
        </p>
      </details>
    )
  }

  const { discovery, capture } = scorecard
  return (
    <details className="radar-scorecard">
      {/* 胜率从顶部 KPI 行移到这里：那一行其余四格是「标签 + 大数字」，而胜率是一句
          长话，视觉语法不一致；而且它本质上属于成绩单。 */}
      <summary>成绩单 · {discovery.ruleVersion} · UNVALIDATED · {headlineWinRate(capture)}</summary>

      <section aria-labelledby="radar-discovery-title">
        <h3 id="radar-discovery-title">筛选器：上过榜的候选后来怎么样</h3>
        <p className="radar-scorecard-meta">
          已记录 {props.rankingSessions} 个交易日 · 待结算 {discovery.pendingRows.toLocaleString()}
          {discovery.unresolvableRows > 0 && ` · 不可结算 ${discovery.unresolvableRows}`}
        </p>
        <div className="radar-scorecard-scroll">
          <table>
            <thead>
              <tr>
                <th>区间</th><th>已结算</th><th>独立周期</th>
                <th>前 {discovery.displayedRankLimit} 中位超额</th>
                <th>跑赢池内</th><th>右尾 ≥+50%</th><th>最差</th>
                <th>曾到最高</th><th>曾到最低</th>
              </tr>
            </thead>
            <tbody>
              {discovery.horizons.map((horizon) => (
                <tr key={horizon.horizon} className={horizon.sufficient ? undefined : 'is-insufficient'}>
                  <th scope="row">{horizon.horizon}</th>
                  <td>{horizon.settledRows.toLocaleString()}</td>
                  <td>{horizon.independentPeriods}</td>
                  <td>{pct(horizon.displayed.medianExcessVsPoolPct)}</td>
                  <td>{rate(horizon.displayed.hitRateVsPool)}</td>
                  <td>{horizon.settledRows === 0 ? DASH : horizon.displayed.rightTailCount}</td>
                  <td>{pct(horizon.displayed.worstReturnPct)}</td>
                  <td>{pct(horizon.displayed.medianMaxReturnPct)}</td>
                  <td>{pct(horizon.displayed.medianMinReturnPct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="radar-scorecard-caveat">
          <strong>行数不是样本数。</strong>
          同一个交易日结算的两百条跟着同一波市场动，只算一次观察，
          所以样本单位是「独立周期」＝交易日数 ÷ 区间长度。
          独立周期不足 {scorecard.minimumIndependentPeriods} 时，本表不对优势下任何结论。
        </p>
        <p className="radar-scorecard-caveat">
          「中位超额」比的是<strong>同期全池中位数</strong>，不是 SPY——高 beta 标的上
          「跑赢 SPY」主要反映 beta 而不是排序能力。「前 {discovery.displayedRankLimit} 名 vs 全池」
          量的是排序，「全池 vs SPY」量的是门禁。
        </p>
      </section>

      <section aria-labelledby="radar-capture-title">
        <h3 id="radar-capture-title">你的执行：加进模拟盘的后来怎么样</h3>
        <p className="radar-scorecard-meta">
          持仓 {capture.open} · 已平仓 {capture.closed} · 可定价 {capture.priced}
          {capture.unpriced > 0 && ` · 缺价 ${capture.unpriced}`}
        </p>
        <dl className="radar-scorecard-capture">
          <div><dt>中位收益</dt><dd>{pct(capture.medianReturnPct)}</dd></div>
          <div><dt>跑赢整张名单</dt><dd>{rate(capture.hitRateVsList)}</dd></div>
          <div><dt>中位超额</dt><dd>{pct(capture.medianExcessVsListPct)}</dd></div>
          <div><dt>最好</dt><dd>{pct(capture.bestReturnPct)}</dd></div>
          <div><dt>最差</dt><dd>{pct(capture.worstReturnPct)}</dd></div>
        </dl>
        <p className="radar-scorecard-caveat">
          基准是「<strong>当天等权买下整张名单</strong>」，不是 SPY——它回答的是
          「我从名单里挑的那几个，比闭眼全买好吗」。
          {!capture.sufficient && ` 当前 ${capture.priced} 笔可定价，不足 ${scorecard.minimumIndependentPeriods} 笔，不区分优势与运气。`}
        </p>
      </section>
    </details>
  )
}

const DASH = '—'

/** An unmeasured quantity is a dash. A zero here would read as a measured result. */
function pct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return DASH
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`
}

function rate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return DASH
  return `${(value * 100).toFixed(0)}%`
}

/**
 * The three states a win rate can be in, kept distinct.
 *
 * A dash in this slot reads as broken rather than as unmeasurable, so "有持仓但基准还
 * 没结算" gets its own wording. The list baseline needs that session's whole displayed
 * slice to settle at the capture horizon, which happens weeks after the position opens.
 */
export function headlineWinRate(capture: RadarCaptureScorecardDto): string {
  if (capture.priced === 0) return '尚无已结算结果'
  if (capture.hitRateVsList === null) return `${capture.priced} 笔在跟踪 · 名单基准待结算`
  return `${rate(capture.hitRateVsList)} 跑赢名单（${capture.priced} 笔）`
}

export function summarizeHorizon(horizon: RadarHorizonScorecardDto): string {
  if (horizon.settledRows === 0) return '尚无已结算结果'
  const stats: RadarCohortStatsDto = horizon.displayed
  const base = `${pct(stats.medianExcessVsPoolPct)} 中位超额 · ${rate(stats.hitRateVsPool)} 跑赢池内`
  return horizon.sufficient ? base : `${base}（独立周期 ${horizon.independentPeriods}，样本不足）`
}
