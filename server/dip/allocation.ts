/**
 * Smart Allocation 检验：钱到账立即投入，只决定「放在哪」。数据为 Kenneth French 10 行业月度市值加权收益
 * （1926 起、含分红、组合层面无幸存者偏差）与同库的市场收益、1 个月国库券利率。
 *
 * 规则全部取自文献原版，跑数之前写定，不调参：
 * - IND_MOM（Moskowitz–Grinblatt 1999）：等权持有过去 12 个月（跳过最近 1 个月）累计收益最高的 3 个行业。
 * - TSMOM（Moskowitz–Ooi–Pedersen 2012，只做多）：市场过去 12 个月超额收益 > 0 持有市场，否则持有国库券。
 * - DUAL（Antonacci）：TSMOM 在场时持 IND_MOM，否则国库券。
 * - 第 t 月的权重只用 t−1 月及以前的收益。每月 $1,000 月初到账即按目标权重投入，整户每月再平衡，
 *   交易成本 = 0.1% × 成交额（定投同样付）。不计税：应税账户里调仓卖出会产生资本利得税，真实结果更差。
 */

export const ALLOCATION_VERSION = 'allocation-v1'
export const INDUSTRY_COUNT = 10
const COST = 0.001
const MONTHLY = 1_000

export interface MonthlyData {
  readonly months: readonly string[]
  /** industries[t][i]：第 t 月第 i 个行业的收益（小数）。 */
  readonly industries: readonly (readonly number[])[]
  readonly market: readonly number[]
  readonly riskFree: readonly number[]
}

export type StrategyId = 'MKT' | 'IND_MOM' | 'TSMOM' | 'DUAL'
/** 权重向量：前 10 个是行业，第 11 个是市场，第 12 个是国库券。 */
export type Weights = readonly number[]
const SLOTS = INDUSTRY_COUNT + 2
const MARKET = INDUSTRY_COUNT
const BILLS = INDUSTRY_COUNT + 1

const compound = (returns: readonly number[]) => returns.reduce((value, item) => value * (1 + item), 1) - 1

function weights(entries: readonly [number, number][]): number[] {
  const out = new Array<number>(SLOTS).fill(0)
  for (const [slot, weight] of entries) out[slot] += weight
  return out
}

export function topIndustries(data: MonthlyData, t: number, count = 3): number[] {
  // 12-1：t−12 … t−2，共 11 个月，跳过 t−1。
  const scores = Array.from({ length: INDUSTRY_COUNT }, (_, industry) =>
    compound(data.industries.slice(t - 12, t - 1).map((row) => row[industry])))
  return scores.map((score, industry) => [score, industry] as const).sort((a, b) => b[0] - a[0]).slice(0, count).map(([, industry]) => industry)
}

export function marketTrendPositive(data: MonthlyData, t: number): boolean {
  const excess = data.market.slice(t - 12, t).map((value, k) => value - data.riskFree[t - 12 + k])
  return compound(excess) > 0
}

export interface SignalSource {
  readonly top: (t: number) => readonly number[]
  readonly trend: (t: number) => boolean
}

export function realSignals(data: MonthlyData): SignalSource {
  return { top: (t) => topIndustries(data, t), trend: (t) => marketTrendPositive(data, t) }
}

export function targetWeights(strategy: StrategyId, t: number, signals: SignalSource): Weights {
  const momentum = () => weights(signals.top(t).map((industry) => [industry, 1 / 3]))
  switch (strategy) {
    case 'MKT': return weights([[MARKET, 1]])
    case 'IND_MOM': return momentum()
    case 'TSMOM': return signals.trend(t) ? weights([[MARKET, 1]]) : weights([[BILLS, 1]])
    case 'DUAL': return signals.trend(t) ? momentum() : weights([[BILLS, 1]])
  }
}

export interface AllocationResult {
  readonly from: string
  readonly to: string
  readonly contributed: number
  /** 定投口径的期末资产。 */
  readonly terminalWealth: number
  /** 时间加权（不含新增资金）的月收益序列，已扣成本。 */
  readonly monthlyReturns: readonly number[]
  readonly cagrPct: number
  readonly volatilityPct: number
  readonly sharpe: number
  readonly maxDrawdownPct: number
}

/** 模拟 [start, end) 月份。start 至少为 12，保证信号有一年历史。 */
export function simulateAllocation(data: MonthlyData, strategy: StrategyId, start: number, end: number, signals = realSignals(data)): AllocationResult {
  if (start < 12) throw new Error('需要至少 12 个月的历史才能产生信号')
  let holdings = new Array<number>(SLOTS).fill(0)
  let contributed = 0
  const monthlyReturns: number[] = []
  const slotReturn = (t: number, slot: number) => slot < INDUSTRY_COUNT ? data.industries[t][slot] : slot === MARKET ? data.market[t] : data.riskFree[t]

  let drifted: number[] | undefined
  for (let t = start; t < end; t += 1) {
    const target = targetWeights(strategy, t, signals)
    // 资金口径：存量 + 新钱一起按目标权重成交，按成交额付成本。
    const total = holdings.reduce((sum, value) => sum + value, 0) + MONTHLY
    const traded = target.reduce((sum, weight, slot) => sum + Math.abs(weight * total - holdings[slot]), 0)
    holdings = target.map((weight) => weight * (total - traded * COST))
    holdings = holdings.map((value, slot) => value * (1 + slotReturn(t, slot)))
    contributed += MONTHLY
    // 时间加权口径：目标组合收益 − 成本 × 存量换手（首月按全额买入）。
    const turnover = drifted ? target.reduce((sum, weight, slot) => sum + Math.abs(weight - drifted![slot]), 0) : 1
    const gross = portfolioReturn(target, t, slotReturn)
    monthlyReturns.push(gross - turnover * COST)
    drifted = target.map((weight, slot) => weight * (1 + slotReturn(t, slot)) / (1 + gross))
  }

  const riskFree = data.riskFree.slice(start, end)
  return {
    from: data.months[start],
    to: data.months[end - 1],
    contributed,
    terminalWealth: Math.round(holdings.reduce((sum, value) => sum + value, 0)),
    monthlyReturns,
    ...stats(monthlyReturns, riskFree),
  }
}

function portfolioReturn(target: Weights, t: number, slotReturn: (t: number, slot: number) => number) {
  return target.reduce((sum, weight, slot) => sum + weight * slotReturn(t, slot), 0)
}

export function stats(returns: readonly number[], riskFree: readonly number[]) {
  const n = returns.length
  const growth = returns.reduce((value, item) => value * (1 + item), 1)
  const excess = returns.map((value, k) => value - riskFree[k])
  const meanExcess = excess.reduce((sum, value) => sum + value, 0) / n
  const mean = returns.reduce((sum, value) => sum + value, 0) / n
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1)
  let peak = 1
  let value = 1
  let maxDrawdown = 0
  for (const item of returns) {
    value *= 1 + item
    peak = Math.max(peak, value)
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak)
  }
  return {
    cagrPct: Number(((growth ** (12 / n) - 1) * 100).toFixed(2)),
    volatilityPct: Number((Math.sqrt(variance * 12) * 100).toFixed(2)),
    sharpe: Number(((meanExcess * 12) / Math.sqrt(variance * 12)).toFixed(3)),
    maxDrawdownPct: Number((maxDrawdown * 100).toFixed(1)),
  }
}

/**
 * 风险对等：把策略的超额收益按 k = 市场波动 / 策略波动 缩放（k 用同一区间事后算出，标明为事后）。
 * 然后按同样每月 $1,000 重算期末资产。
 */
export function volMatchedWealth(strategyReturns: readonly number[], marketReturns: readonly number[], riskFree: readonly number[]): number {
  const vol = (returns: readonly number[]) => {
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
    return Math.sqrt(returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1))
  }
  const k = vol(marketReturns) / vol(strategyReturns)
  let wealth = 0
  strategyReturns.forEach((value, index) => {
    wealth = (wealth + MONTHLY) * (1 + riskFree[index] + k * (value - riskFree[index]))
  })
  return Math.round(wealth)
}

/** 随机对照：行业随机挑 3 个；趋势信号按真实在场比例随机打乱。种子可复现。 */
export function randomSignals(data: MonthlyData, start: number, end: number, seed: number): SignalSource {
  let state = seed >>> 0
  const random = () => ((state = (state * 1_664_525 + 1_013_904_223) >>> 0) / 4_294_967_296)
  const picks = new Map<number, number[]>()
  for (let t = start; t < end; t += 1) {
    const pool = Array.from({ length: INDUSTRY_COUNT }, (_, industry) => industry)
    for (let index = pool.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1))
      ;[pool[index], pool[swap]] = [pool[swap], pool[index]]
    }
    picks.set(t, pool.slice(0, 3))
  }
  const real = Array.from({ length: end - start }, (_, k) => marketTrendPositive(data, start + k))
  for (let index = real.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    ;[real[index], real[swap]] = [real[swap], real[index]]
  }
  return { top: (t) => picks.get(t)!, trend: (t) => real[t - start] }
}

/** 解析 French 库 CSV 的第一张表（月度 YYYYMM 或日度 YYYYMMDD），遇到第一行非日期即停止。 */
export function parseFrenchMonthly(csv: string): { readonly header: readonly string[]; readonly rows: readonly { readonly month: string; readonly values: readonly number[] }[] } {
  const lines = csv.split(/\r?\n/)
  const headerIndex = lines.findIndex((line) => line.startsWith(','))
  if (headerIndex < 0) throw new Error('找不到表头')
  const header = lines[headerIndex].split(',').slice(1).map((cell) => cell.trim())
  const rows: { month: string; values: number[] }[] = []
  for (const line of lines.slice(headerIndex + 1)) {
    const cells = line.split(',').map((cell) => cell.trim())
    if (!/^(\d{6}|\d{8})$/.test(cells[0] ?? '')) break
    const values = cells.slice(1).map(Number)
    if (values.some((value) => !Number.isFinite(value) || value <= -99.99)) throw new Error(`${cells[0]} 有缺失值`)
    rows.push({ month: cells[0], values: values.map((value) => value / 100) })
  }
  return { header, rows }
}
