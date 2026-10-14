/**
 * 行业轮动前向账本 rotation-v1。规则与 allocation-v1（French 10 行业百年回测）相同，换成可交易的 SPDR 行业 ETF：
 * - IND_MOM：等权持有 12-1 动量（上上月末 / 13 个月前月末）最高的 3 只行业 ETF。
 * - TSMOM：SPY 过去 12 个月收益 > BIL 过去 12 个月收益则持 SPY，否则持 BIL。
 * - DUAL：TSMOM 在场时持 IND_MOM，否则 BIL。
 * - M 月的决策只用 M−1 月及以前的月末收盘；M 月第一个交易日开盘成交。每月 $1,000，整户再平衡，成本 0.1%。
 * - 基准：同日开盘定投 SPY，同样付 0.1%。
 *
 * 冻结约定：改这里的任何口径都必须换 ROTATION_RULE_VERSION 并设新的起始月；旧决策永不覆写。
 * 起始月取今天之后的第一个整月，账本里没有一笔是事后补记的。
 */

export const ROTATION_RULE_VERSION = 'rotation-v1'
export const ROTATION_START_MONTH = '2026-11'
export const SECTOR_ETFS = ['XLK', 'XLF', 'XLE', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC'] as const
export const BENCHMARK = 'SPY'
export const BILLS = 'BIL'
export const ROTATION_SYMBOLS = [...SECTOR_ETFS, BENCHMARK, BILLS] as const
export const ROTATION_STRATEGIES = ['IND_MOM', 'TSMOM', 'DUAL'] as const
export type RotationStrategy = typeof ROTATION_STRATEGIES[number]
export type RotationWeights = Readonly<Record<string, number>>

const MONTHLY = 1_000
const COST = 0.001

export interface DailyBar { readonly date: string; readonly open: number; readonly close: number }

/** 每个自然月最后一根日线的收盘价，按月份升序。 */
export function monthEndCloses(bars: readonly DailyBar[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const bar of bars) out.set(bar.date.slice(0, 7), bar.close)
  return out
}

export function previousMonth(month: string, back = 1): string {
  const [year, mon] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, mon - 1 - back, 1))
  return date.toISOString().slice(0, 7)
}

/**
 * M 月的目标权重。signalMonth = M−1：用它的月末收盘作为「最新」。
 * 任何一只需要的月末收盘缺失都抛错——数据不全不做决策，不拿默认值顶上。
 */
export function decideRotation(signalMonth: string, closes: Readonly<Record<string, ReadonlyMap<string, number>>>): Record<RotationStrategy, RotationWeights> {
  const close = (symbol: string, month: string) => {
    const value = closes[symbol]?.get(month)
    if (value === undefined) throw new Error(`${symbol} 缺少 ${month} 月末收盘，不能决策`)
    return value
  }
  const momentum = SECTOR_ETFS
    .map((symbol) => [symbol, close(symbol, previousMonth(signalMonth, 1)) / close(symbol, previousMonth(signalMonth, 12)) - 1] as const)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const top: RotationWeights = Object.fromEntries(momentum.slice(0, 3).map(([symbol]) => [symbol, 1 / 3]))
  const yearReturn = (symbol: string) => close(symbol, signalMonth) / close(symbol, previousMonth(signalMonth, 12)) - 1
  const trendUp = yearReturn(BENCHMARK) > yearReturn(BILLS)
  return {
    IND_MOM: top,
    TSMOM: trendUp ? { [BENCHMARK]: 1 } : { [BILLS]: 1 },
    DUAL: trendUp ? top : { [BILLS]: 1 },
  }
}

export interface RotationDecision {
  readonly month: string
  readonly strategy: RotationStrategy
  readonly weights: RotationWeights
}

export interface RotationPerformance {
  readonly strategy: RotationStrategy | 'SPY_DCA'
  readonly months: number
  readonly contributed: number
  readonly wealth: number
  /** 相对 SPY 定投的期末资产差（%）；零样本为 null。 */
  readonly edgePct: number | null
}

/**
 * 用已记录的决策在真实日线上回放资金账户。每个决策月在该月第一个交易日开盘成交。
 * 决策月份必须连续：中间缺一个月说明账本断了，直接报错而不是跳过。
 */
export function replayRotation(decisions: readonly RotationDecision[], bars: Readonly<Record<string, readonly DailyBar[]>>): RotationPerformance[] {
  const months = [...new Set(decisions.map((decision) => decision.month))].sort()
  months.forEach((month, index) => {
    if (index > 0 && previousMonth(month) !== months[index - 1]) throw new Error(`账本在 ${months[index - 1]} 与 ${month} 之间断开`)
  })
  const spy = bars[BENCHMARK] ?? []
  const firstOpen = (symbol: string, month: string) => {
    const bar = (bars[symbol] ?? []).find((item) => item.date.startsWith(month))
    if (!bar) throw new Error(`${symbol} 没有 ${month} 的成交日`)
    return bar.open
  }
  const lastClose = (symbol: string) => {
    const bar = bars[symbol]?.at(-1)
    if (!bar) throw new Error(`${symbol} 没有行情`)
    return bar.close
  }
  const tradable = months.filter((month) => spy.some((bar) => bar.date.startsWith(month)))

  const run = (weightsFor: (month: string) => RotationWeights) => {
    let shares: Record<string, number> = {}
    for (const month of tradable) {
      const weights = weightsFor(month)
      const symbols = new Set([...Object.keys(shares), ...Object.keys(weights)])
      const price = Object.fromEntries([...symbols].map((symbol) => [symbol, firstOpen(symbol, month)]))
      const total = Object.entries(shares).reduce((sum, [symbol, count]) => sum + count * price[symbol], 0) + MONTHLY
      const traded = [...symbols].reduce((sum, symbol) => sum + Math.abs((weights[symbol] ?? 0) * total - (shares[symbol] ?? 0) * price[symbol]), 0)
      const investable = total - traded * COST
      shares = Object.fromEntries(Object.entries(weights).map(([symbol, weight]) => [symbol, weight * investable / price[symbol]]))
    }
    return Object.entries(shares).reduce((sum, [symbol, count]) => sum + count * lastClose(symbol), 0)
  }

  const benchmark = run(() => ({ [BENCHMARK]: 1 }))
  const contributed = tradable.length * MONTHLY
  const edge = (wealth: number) => tradable.length === 0 ? null : Number(((wealth / benchmark - 1) * 100).toFixed(2))
  return [
    { strategy: 'SPY_DCA', months: tradable.length, contributed, wealth: Math.round(benchmark), edgePct: null },
    ...ROTATION_STRATEGIES.map((strategy) => {
      const wealth = run((month) => decisions.find((decision) => decision.month === month && decision.strategy === strategy)!.weights)
      return { strategy, months: tradable.length, contributed, wealth: Math.round(wealth), edgePct: edge(wealth) }
    }),
  ]
}
