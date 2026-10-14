import { calculateRsi } from '../market/metrics.ts'

/**
 * Smart Entry v1：外部方案「同样每月 $1,000，让系统决定每一美元何时进场」的确定性第一版。
 *
 * 所有参数在看数据之前定死，抄自方案原文，没有调参：
 * - 打分 = 趋势 25 + 回撤 25 + 动量 20 + 波动 15 + 宽度 15。
 *   各分项用「截至当天的历史分位」换算，只看过去，天然 walk-forward，没有拟合步骤。
 * - 到账日：分数 ≥85 投 100%，60–84 投 60%，<60 投 30%（方案的 1000 / 600 / 300）。
 * - 之后每天：现金等待 ≤7 天要求 85 分，8–15 天 78 分，之后 70 分；达标投剩余现金 50%，≥90 分全投。
 * - 等满 30 个自然日的那笔钱强制投入。
 * - 信号用当天收盘算，次日开盘成交（防前视）。定投也在到账日开盘买，时点对称。
 * - 未投现金按 3 个月国库券利率逐日计息。
 *
 * 方案没说「恐慌」算加分还是减分，这里按逆向口径：VIX 越高分越高。这是唯一一处自行解读。
 */

export const SMART_ENTRY_VERSION = 'smart-entry-v1'
const MIN_HISTORY = 252
const MONTHLY = 1_000
const NEUTRAL = 0.5

export interface EntryBar {
  readonly date: string
  readonly open: number
  readonly close: number
  /** 当日 VIX 收盘；缺失则波动分项取中性。 */
  readonly vix?: number
  /** RSP/SPY 比值；缺失则宽度分项取中性。 */
  readonly breadth?: number
}

export interface EntryScore {
  readonly total: number
  readonly trend: number
  readonly pullback: number
  readonly momentum: number
  readonly volatility: number
  readonly breadth: number
}

/** 历史分位：当前值严格大于多少比例的过去值。只看过去，插入有序数组。 */
export class ExpandingRank {
  private readonly sorted: number[] = []
  get size() { return this.sorted.length }
  rank(value: number): number {
    return this.sorted.length === 0 ? NEUTRAL : this.lowerBound(value) / this.sorted.length
  }
  add(value: number) { this.sorted.splice(this.lowerBound(value), 0, value) }
  private lowerBound(value: number) {
    let low = 0
    let high = this.sorted.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (this.sorted[mid] < value) low = mid + 1
      else high = mid
    }
    return low
  }
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const depth = (closes: readonly number[], end: number, window: number) =>
  1 - closes[end] / Math.max(...closes.slice(Math.max(0, end - window + 1), end + 1))

export function entryScores(bars: readonly EntryBar[]): (EntryScore | undefined)[] {
  const closes = bars.map((bar) => bar.close)
  const ranks = { dd5: new ExpandingRank(), dd20: new ExpandingRank(), dd60: new ExpandingRank(), rsi: new ExpandingRank(), vix: new ExpandingRank(), breadth: new ExpandingRank() }
  return bars.map((bar, index) => {
    if (index < 200) return undefined
    const sma = (length: number) => mean(closes.slice(index - length + 1, index + 1))
    const sma200 = sma(200)
    const trend = 0.5 * Number(bar.close > sma200) + 0.5 * Number(sma(50) > sma200)

    const features = {
      dd5: depth(closes, index, 5),
      dd20: depth(closes, index, 20),
      dd60: depth(closes, index, 60),
      rsi: calculateRsi(closes.slice(index - 14, index + 1), 14) ?? 50,
      vix: bar.vix,
      breadth: bar.breadth !== undefined && bars[index - 20].breadth !== undefined ? bar.breadth / bars[index - 20].breadth! - 1 : undefined,
    }
    const ready = ranks.dd20.size >= MIN_HISTORY
    const pullback = mean([ranks.dd5.rank(features.dd5), ranks.dd20.rank(features.dd20), ranks.dd60.rank(features.dd60)])
    const momentum = 1 - ranks.rsi.rank(features.rsi)
    const volatility = features.vix === undefined || ranks.vix.size < MIN_HISTORY ? NEUTRAL : ranks.vix.rank(features.vix)
    const breadth = features.breadth === undefined || ranks.breadth.size < MIN_HISTORY ? NEUTRAL : ranks.breadth.rank(features.breadth)
    ranks.dd5.add(features.dd5)
    ranks.dd20.add(features.dd20)
    ranks.dd60.add(features.dd60)
    ranks.rsi.add(features.rsi)
    if (features.vix !== undefined) ranks.vix.add(features.vix)
    if (features.breadth !== undefined) ranks.breadth.add(features.breadth)
    if (!ready) return undefined

    const parts = { trend: trend * 25, pullback: pullback * 25, momentum: momentum * 20, volatility: volatility * 15, breadth: breadth * 15 }
    return { total: parts.trend + parts.pullback + parts.momentum + parts.volatility + parts.breadth, ...parts }
  })
}

export interface DailyRate { readonly date: string; readonly value: number }

export interface EntryResult {
  readonly start: string
  readonly end: string
  readonly contributed: number
  readonly dcaWealth: number
  readonly smartWealth: number
  readonly edgePct: number
  readonly dcaXirrPct: number
  readonly smartXirrPct: number
  /** 平均每天有多少现金没进场。 */
  readonly averageCash: number
  /** 按金额加权的平均等待天数。 */
  readonly averageWaitDays: number
  readonly dcaAverageCost: number
  readonly smartAverageCost: number
}

const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000

/** scores[i] 由第 i 天收盘算出，只能影响第 i+1 天开盘的成交。 */
export function simulateSmartEntry(bars: readonly EntryBar[], scores: readonly (number | undefined)[], rates: readonly DailyRate[] = []): EntryResult {
  const first = scores.findIndex((score) => score !== undefined)
  if (first < 0 || first >= bars.length - 1) throw new Error('有效分数不足，无法回测')
  let dcaShares = 0
  let dcaSpent = 0
  let shares = 0
  let spent = 0
  let contributed = 0
  let rate = 0
  let rateIndex = 0
  let cashDays = 0
  let waitDollarDays = 0
  let investedDollars = 0
  const tranches: { arrived: string; amount: number }[] = []
  const flows: { date: string; amount: number }[] = []
  const cash = () => tranches.reduce((sum, tranche) => sum + tranche.amount, 0)
  const invest = (amount: number, date: string, price: number) => {
    let left = amount
    while (left > 1e-9 && tranches.length > 0) {
      const take = Math.min(left, tranches[0].amount)
      waitDollarDays += take * days(tranches[0].arrived, date)
      investedDollars += take
      tranches[0].amount -= take
      left -= take
      if (tranches[0].amount <= 1e-9) tranches.shift()
    }
    shares += (amount - left) / price
    spent += amount - left
  }

  for (let index = first + 1; index < bars.length; index += 1) {
    const { date, open } = bars[index]
    const score = scores[index - 1] ?? 0
    while (rateIndex < rates.length && rates[rateIndex].date <= date) rate = rates[rateIndex++].value
    const growth = 1 + (rate / 100) * (days(bars[index - 1].date, date) / 365)
    for (const tranche of tranches) tranche.amount *= growth

    if (index === first + 1 || date.slice(0, 7) !== bars[index - 1].date.slice(0, 7)) {
      contributed += MONTHLY
      flows.push({ date, amount: -MONTHLY })
      dcaShares += MONTHLY / open
      dcaSpent += MONTHLY
      tranches.push({ arrived: date, amount: MONTHLY })
      invest(MONTHLY * (score >= 85 ? 1 : score >= 60 ? 0.6 : 0.3), date, open)
      // 到账日只投新到的这一笔：invest 按先进先出扣，旧现金先被扣时等价，总额不变。
    }

    if (tranches.length > 0) {
      const age = days(tranches[0].arrived, date)
      const required = age <= 7 ? 85 : age <= 15 ? 78 : 70
      if (score >= required) invest(cash() * (score >= 90 ? 1 : 0.5), date, open)
      const overdue = tranches.filter((tranche) => days(tranche.arrived, date) >= 30).reduce((sum, tranche) => sum + tranche.amount, 0)
      if (overdue > 0) invest(overdue, date, open)
    }
    cashDays += cash()
  }

  const last = bars[bars.length - 1]
  const dcaWealth = dcaShares * last.close
  const smartWealth = shares * last.close + cash()
  const period = bars.length - first - 1
  return {
    start: bars[first + 1].date,
    end: last.date,
    contributed,
    dcaWealth: Math.round(dcaWealth),
    smartWealth: Math.round(smartWealth),
    edgePct: Number(((smartWealth / dcaWealth - 1) * 100).toFixed(2)),
    dcaXirrPct: xirr([...flows, { date: last.date, amount: dcaWealth }]),
    smartXirrPct: xirr([...flows, { date: last.date, amount: smartWealth }]),
    averageCash: Math.round(cashDays / period),
    averageWaitDays: Number((waitDollarDays / Math.max(investedDollars, 1)).toFixed(1)),
    dcaAverageCost: Number((dcaSpent / dcaShares).toFixed(2)),
    smartAverageCost: Number((spent / shares).toFixed(2)),
  }
}

/** 资金加权年化收益（%），二分法。 */
export function xirr(flows: readonly { date: string; amount: number }[]): number {
  const t0 = flows[0].date
  const npv = (rate: number) => flows.reduce((sum, flow) => sum + flow.amount / (1 + rate) ** (days(t0, flow.date) / 365), 0)
  let low = -0.99
  let high = 10
  for (let step = 0; step < 200; step += 1) {
    const mid = (low + high) / 2
    if (npv(mid) > 0) low = mid
    else high = mid
  }
  return Number((((low + high) / 2) * 100).toFixed(2))
}

export interface ScoreBucket { readonly label: string; readonly samples: number; readonly meanForward20Pct: number | null }

/** 方案第九节：分数越高，之后 20 个交易日（次日开盘 → 第 20 日收盘）收益是否越高。 */
export function scoreBuckets(bars: readonly EntryBar[], scores: readonly (number | undefined)[]): { readonly unconditionalPct: number; readonly buckets: readonly ScoreBucket[] } {
  const edges = [0, 50, 60, 70, 80, 90, 101]
  const groups = edges.slice(0, -1).map(() => [] as number[])
  const all: number[] = []
  scores.forEach((score, index) => {
    if (score === undefined || index + 20 >= bars.length) return
    const forward = (bars[index + 20].close / bars[index + 1].open - 1) * 100
    all.push(forward)
    groups[edges.findIndex((edge, at) => score >= edge && score < edges[at + 1])].push(forward)
  })
  return {
    unconditionalPct: Number(mean(all).toFixed(2)),
    buckets: groups.map((group, at) => ({
      label: at === 0 ? '<50' : at === groups.length - 1 ? '90+' : `${edges[at]}–${edges[at + 1]}`,
      samples: group.length,
      meanForward20Pct: group.length === 0 ? null : Number(mean(group).toFixed(2)),
    })),
  }
}

/** 打乱真实分数的时间顺序：分布不变、择时信息被摧毁。用于判断赢面来自信号还是来自分批规则本身。 */
export function shuffled<T>(values: readonly T[], seed: number): T[] {
  const copy = [...values]
  let state = seed
  const random = () => ((state = (state * 1_664_525 + 1_013_904_223) >>> 0) / 4_294_967_296)
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    ;[copy[index], copy[swap]] = [copy[swap], copy[index]]
  }
  return copy
}
