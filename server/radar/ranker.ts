import { stableHash } from '../lib/stable-hash.ts'

/**
 * Cross-sectional ranking of a mechanically generated universe. No predictive claim.
 *
 * This ranks; it does not recommend. Nothing here has been shown to have timing edge —
 * the two engines already in this repository both measured ~0 excess, and this one has
 * no forward samples at all. Its stated job is narrowing thousands of symbols to a
 * couple of dozen by a rule the user can audit, which is true whether or not the rule
 * predicts anything.
 *
 * Every exclusion is reported rather than silently dropped: a name missing from the
 * list because its data is broken looks identical to a name that simply ranked low,
 * and that is exactly how a screen quietly stops screening.
 *
 * The four guards below each exist because a live run produced a wrong answer without
 * it, not because they seemed prudent:
 *
 * - `minAnnualVol` — score is momentum/volatility, so a collapsing denominator wins.
 *   Volatility collapses when a stock is pinned to an announced cash acquisition price
 *   (SLAB, DBRG, AES ranked #1/#4/#13 with 3-4% annual vol and no upside left).
 * - `maxDailyMove` — a single session cannot gain 200%; that is an unadjusted corporate
 *   action. Wolfspeed's 2025 reorganisation left a +1726% day and ranked #4 on fiction.
 *   Six of 1259 names carried such artifacts.
 * - `priceAboveSmaSessions` — 12-1 momentum keeps crediting a move that ended eleven
 *   months ago. Eight of 25 ranked names were flat-to-down over the trailing quarter.
 *   A trend that is not currently intact is not a trend. 50 follows the existing
 *   `slowSessions` convention in trend/rules.ts rather than introducing a new number.
 * - `topDayCount` — momentum earned entirely in a few gap days is a step function (a
 *   clinical readout), not a repricing process, and continuation has no reason to be
 *   expected. The test asks the question directly: with its best few days removed, was
 *   the stock still rising? A ratio of top days to total return was tried first and was
 *   wrong — the denominator approaches zero for low-momentum names, so COR at +8% for
 *   the year scored 187% and was reported as jump-driven when it is merely flat. The
 *   subtraction has no threshold to tune and states a fact rather than a proportion.
 *   It discriminates by shape, not by sector: a genuinely trending biotech qualifies.
 */
export const RANK_RULE_VERSION = 'rank-v1' as const

export interface RankRuleSnapshot {
  readonly version: typeof RANK_RULE_VERSION
  readonly momentum: Readonly<{ totalSessions: 252; skipSessions: 21 }>
  readonly minHistorySessions: 260
  readonly advSessions: 20
  readonly minAdvUsd: 50_000_000
  readonly volSessions: 60
  readonly minAnnualVol: 0.15
  readonly maxDailyMove: 2
  readonly priceAboveSmaSessions: 50
  readonly topDayCount: 3
}

export function buildRankRuleSnapshot(): RankRuleSnapshot {
  return Object.freeze({
    version: RANK_RULE_VERSION,
    momentum: Object.freeze({ totalSessions: 252, skipSessions: 21 } as const),
    minHistorySessions: 260,
    advSessions: 20,
    minAdvUsd: 50_000_000,
    volSessions: 60,
    minAnnualVol: 0.15,
    maxDailyMove: 2,
    priceAboveSmaSessions: 50,
    topDayCount: 3,
  } as const)
}

export const RANK_RULES = buildRankRuleSnapshot()
export const RANK_RULES_HASH = stableHash(RANK_RULES)

export type RankExclusion =
  | 'INSUFFICIENT_HISTORY'
  | 'BAD_PRICE_DATA'
  | 'ILLIQUID'
  | 'VOLATILITY_FLOOR'
  | 'CORPORATE_ACTION_ARTIFACT'
  | 'TREND_NOT_INTACT'
  | 'JUMP_DRIVEN'

export interface RankCandidateInput {
  readonly symbol: string
  /** Ascending, split/dividend adjusted closes. */
  readonly closes: readonly number[]
  /** Ascending share volumes, aligned with `closes`. */
  readonly volumes: readonly number[]
}

export interface ScoredCandidate {
  readonly symbol: string
  readonly score: number
  readonly momentum12_1: number
  readonly annualVolatility: number
  readonly advUsd: number
  readonly distanceToSma: number
  readonly return63: number
  /** 252-session return with the best `topDayCount` sessions removed. Must be positive. */
  readonly returnExTopDays: number
}

export interface ExcludedCandidate {
  readonly symbol: string
  readonly reason: RankExclusion
  readonly detail: string
}

export type RankResult =
  | { readonly status: 'SCORED'; readonly candidate: ScoredCandidate }
  | { readonly status: 'EXCLUDED'; readonly excluded: ExcludedCandidate }

const exclude = (symbol: string, reason: RankExclusion, detail: string): RankResult =>
  ({ status: 'EXCLUDED', excluded: { symbol, reason, detail } })

export function scoreCandidate(input: RankCandidateInput, rules: RankRuleSnapshot = RANK_RULES): RankResult {
  const { symbol, closes, volumes } = input
  const n = closes.length

  if (n < rules.minHistorySessions || volumes.length !== n) {
    return exclude(symbol, 'INSUFFICIENT_HISTORY', `需要 ${rules.minHistorySessions} 根对齐日线，实得 ${n}/${volumes.length}`)
  }
  const window = closes.slice(n - rules.momentum.totalSessions - 1)
  if (window.some((close) => !Number.isFinite(close) || close <= 0)
    || volumes.slice(n - rules.advSessions).some((volume) => !Number.isFinite(volume) || volume < 0)) {
    return exclude(symbol, 'BAD_PRICE_DATA', '价格或成交量序列含缺失、零或负值')
  }

  const advUsd = closes.slice(n - rules.advSessions)
    .reduce((sum, close, index) => sum + close * volumes[n - rules.advSessions + index], 0) / rules.advSessions
  if (advUsd < rules.minAdvUsd) {
    return exclude(symbol, 'ILLIQUID', `20 日成交额 $${(advUsd / 1e6).toFixed(1)}M < $${rules.minAdvUsd / 1e6}M`)
  }

  // 单日 >200% 不是价格变动，是没做对的公司行为（见文件头 maxDailyMove）
  for (let i = n - rules.momentum.totalSessions; i < n; i += 1) {
    const move = closes[i] / closes[i - 1] - 1
    if (move > rules.maxDailyMove) {
      return exclude(symbol, 'CORPORATE_ACTION_ARTIFACT',
        `单日 +${(move * 100).toFixed(0)}% 超过 ${rules.maxDailyMove * 100}%，判为复权缺陷`)
    }
  }

  const dailyReturns: number[] = []
  for (let i = n - rules.volSessions; i < n; i += 1) dailyReturns.push(closes[i] / closes[i - 1] - 1)
  const mean = dailyReturns.reduce((sum, value) => sum + value, 0) / dailyReturns.length
  const variance = dailyReturns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (dailyReturns.length - 1)
  const annualVolatility = Math.sqrt(variance) * Math.sqrt(252)
  if (!Number.isFinite(annualVolatility) || annualVolatility < rules.minAnnualVol) {
    return exclude(symbol, 'VOLATILITY_FLOOR',
      `年化波动 ${(annualVolatility * 100).toFixed(1)}% < ${rules.minAnnualVol * 100}%，多为已宣布收购的钉价标的`)
  }

  const sma = closes.slice(n - rules.priceAboveSmaSessions).reduce((sum, close) => sum + close, 0)
    / rules.priceAboveSmaSessions
  const distanceToSma = closes[n - 1] / sma - 1
  if (distanceToSma <= 0) {
    return exclude(symbol, 'TREND_NOT_INTACT',
      `收盘低于 ${rules.priceAboveSmaSessions} 日均线 ${(distanceToSma * 100).toFixed(1)}%，趋势当前不完好`)
  }

  // 离开最大几个单日之后还在涨吗？不是就是事件阶跃，不是趋势过程
  const logReturns: number[] = []
  for (let i = n - rules.momentum.totalSessions; i < n; i += 1) logReturns.push(Math.log(closes[i] / closes[i - 1]))
  const totalLog = logReturns.reduce((sum, value) => sum + value, 0)
  const topDaysLog = [...logReturns].sort((left, right) => right - left).slice(0, rules.topDayCount)
    .reduce((sum, value) => sum + value, 0)
  const returnExTopDays = Math.exp(totalLog - topDaysLog) - 1
  if (returnExTopDays <= 0) {
    return exclude(symbol, 'JUMP_DRIVEN',
      `去掉最大 ${rules.topDayCount} 个单日后年涨幅为 ${(returnExTopDays * 100).toFixed(0)}%，涨幅全部来自跳变`)
  }

  const momentum12_1 = closes[n - 1 - rules.momentum.skipSessions] / closes[n - 1 - rules.momentum.totalSessions] - 1
  const return63 = closes[n - 1] / closes[n - 64] - 1
  if (!Number.isFinite(momentum12_1)) return exclude(symbol, 'BAD_PRICE_DATA', '动量无法计算')

  return {
    status: 'SCORED',
    candidate: {
      symbol, score: momentum12_1 / annualVolatility, momentum12_1,
      annualVolatility, advUsd, distanceToSma, return63, returnExTopDays,
    },
  }
}

export interface RankingResult {
  readonly ruleVersion: typeof RANK_RULE_VERSION
  readonly rulesHash: string
  /** Highest score first. Position in this list is the rank. */
  readonly scored: readonly ScoredCandidate[]
  readonly excluded: readonly ExcludedCandidate[]
  readonly exclusionCounts: Readonly<Partial<Record<RankExclusion, number>>>
}

export function rankCandidates(
  inputs: readonly RankCandidateInput[],
  rules: RankRuleSnapshot = RANK_RULES,
): RankingResult {
  const scored: ScoredCandidate[] = []
  const excluded: ExcludedCandidate[] = []
  for (const input of inputs) {
    const result = scoreCandidate(input, rules)
    if (result.status === 'SCORED') scored.push(result.candidate)
    else excluded.push(result.excluded)
  }
  scored.sort((left, right) => right.score - left.score || left.symbol.localeCompare(right.symbol))
  const exclusionCounts: Partial<Record<RankExclusion, number>> = {}
  for (const entry of excluded) exclusionCounts[entry.reason] = (exclusionCounts[entry.reason] ?? 0) + 1
  return { ruleVersion: RANK_RULE_VERSION, rulesHash: RANK_RULES_HASH, scored, excluded, exclusionCounts }
}
