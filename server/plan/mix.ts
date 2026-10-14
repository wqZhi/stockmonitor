/**
 * 「我的定投」的纯计算：配置比例的历史表现、当前回撤、历史上同等回撤之后的表现。
 * 不含任何 IO，前后端共用（浏览器里拖比例时即时重算）。
 */

export const PLAN_SYMBOLS = ['SPY', 'QQQ', 'SMH'] as const
export type PlanSymbol = typeof PLAN_SYMBOLS[number]
export type PlanWeights = Readonly<Partial<Record<PlanSymbol, number>>>

export interface DailyClose { readonly date: string; readonly close: number }
export interface MonthlyReturn { readonly month: string; readonly ret: number }

/** 月末对月末收益。第一个月没有起点，丢弃。 */
export function monthlyReturns(closes: readonly DailyClose[]): MonthlyReturn[] {
  const ends: { month: string; close: number }[] = []
  for (const bar of closes) {
    const month = bar.date.slice(0, 7)
    if (ends.at(-1)?.month === month) ends[ends.length - 1] = { month, close: bar.close }
    else ends.push({ month, close: bar.close })
  }
  return ends.slice(1).map((end, index) => ({ month: end.month, ret: end.close / ends[index].close - 1 }))
}

export interface MixStats {
  readonly from: string
  readonly to: string
  readonly months: number
  readonly cagrPct: number
  readonly maxDrawdownPct: number
  /** 最差的连续 12 个月。 */
  readonly worst12mPct: number
  /** 从高点跌下去到重新回到高点，最长花了多少个月（期末仍未回到的按至今计）。 */
  readonly longestUnderwaterMonths: number
  /** 每月定投 $1,000 的期末资产 ÷ 总投入。 */
  readonly dcaMultiple: number
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits))

/**
 * 每月再平衡到目标比例。只用所有有权重的标的共同存在的月份。
 * 有权重的标的在该序列里没有数据时返回 undefined——不拿别的东西顶替。
 */
export function mixStats(series: Readonly<Partial<Record<PlanSymbol, readonly MonthlyReturn[]>>>, weights: PlanWeights): MixStats | undefined {
  const active = PLAN_SYMBOLS.filter((symbol) => (weights[symbol] ?? 0) > 0)
  if (active.length === 0 || active.some((symbol) => !series[symbol]?.length)) return undefined
  const total = active.reduce((sum, symbol) => sum + weights[symbol]!, 0)
  const lookup = Object.fromEntries(active.map((symbol) => [symbol, new Map(series[symbol]!.map((row) => [row.month, row.ret]))]))
  const months = series[active[0]]!.map((row) => row.month).filter((month) => active.every((symbol) => lookup[symbol].has(month)))
  if (months.length < 12) return undefined
  const returns = months.map((month) => active.reduce((sum, symbol) => sum + (weights[symbol]! / total) * lookup[symbol].get(month)!, 0))

  let value = 1
  let peak = 1
  let maxDrawdown = 0
  let underwater = 0
  let longest = 0
  let dca = 0
  for (const ret of returns) {
    value *= 1 + ret
    dca = (dca + 1) * (1 + ret)
    if (value >= peak) {
      peak = value
      underwater = 0
    } else {
      underwater += 1
      longest = Math.max(longest, underwater)
    }
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak)
  }
  let worst12 = Infinity
  for (let index = 12; index <= returns.length; index += 1) {
    worst12 = Math.min(worst12, returns.slice(index - 12, index).reduce((product, ret) => product * (1 + ret), 1) - 1)
  }
  return {
    from: months[0],
    to: months.at(-1)!,
    months: months.length,
    cagrPct: round((value ** (12 / returns.length) - 1) * 100),
    maxDrawdownPct: round(-maxDrawdown * 100),
    worst12mPct: round(worst12 * 100),
    longestUnderwaterMonths: longest,
    dcaMultiple: round(dca / returns.length, 2),
  }
}

export interface CurrentDrawdown { readonly asOf: string; readonly close: number; readonly high: number; readonly highDate: string; readonly pct: number }

export function currentDrawdown(closes: readonly DailyClose[]): CurrentDrawdown {
  if (closes.length === 0) throw new Error('没有行情')
  let high = closes[0]
  for (const bar of closes) if (bar.close >= high.close) high = bar
  const last = closes.at(-1)!
  return { asOf: last.date, close: last.close, high: high.close, highDate: high.date, pct: round((last.close / high.close - 1) * 100) }
}

export interface HorizonStats { readonly label: string; readonly samples: number; readonly meanPct: number | null; readonly worstPct: number | null; readonly positiveShare: number | null }
export interface ThresholdHistory { readonly thresholdPct: number; readonly episodes: number; readonly horizons: readonly HorizonStats[] }

export const DRAWDOWN_THRESHOLDS = [10, 20, 30, 40] as const
const HORIZONS = [{ label: '1 年后', sessions: 252 }, { label: '3 年后', sessions: 756 }] as const

/**
 * 每一轮下跌（两次创新高之间）第一次跌破某个深度的那一天，算之后 1 年、3 年的涨跌。
 * 一轮下跌只算一次，避免同一次大跌被连续几十天重复计数。期末还没走满的不计入。
 */
export function drawdownHistory(closes: readonly DailyClose[]): ThresholdHistory[] {
  const hits = new Map<number, number[]>(DRAWDOWN_THRESHOLDS.map((threshold) => [threshold, []]))
  let peak = 0
  let crossed = new Set<number>()
  closes.forEach((bar, index) => {
    if (bar.close >= peak) {
      peak = bar.close
      crossed = new Set()
      return
    }
    const depth = (1 - bar.close / peak) * 100
    for (const threshold of DRAWDOWN_THRESHOLDS) {
      if (depth >= threshold && !crossed.has(threshold)) {
        crossed.add(threshold)
        hits.get(threshold)!.push(index)
      }
    }
  })
  return DRAWDOWN_THRESHOLDS.map((threshold) => {
    const days = hits.get(threshold)!
    return {
      thresholdPct: threshold,
      episodes: days.length,
      horizons: HORIZONS.map(({ label, sessions }) => {
        const forward = days.filter((day) => day + sessions < closes.length).map((day) => (closes[day + sessions].close / closes[day].close - 1) * 100)
        return {
          label,
          samples: forward.length,
          meanPct: forward.length ? round(forward.reduce((sum, value) => sum + value, 0) / forward.length) : null,
          worstPct: forward.length ? round(Math.min(...forward)) : null,
          positiveShare: forward.length ? round(forward.filter((value) => value > 0).length / forward.length, 2) : null,
        }
      }),
    }
  })
}

/** 校验并规整比例：只认三只、整数、0–100、合计 100。 */
export function normalizeWeights(input: unknown): Record<PlanSymbol, number> {
  if (!input || typeof input !== 'object') throw new Error('比例格式无效')
  const out = {} as Record<PlanSymbol, number>
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(PLAN_SYMBOLS as readonly string[]).includes(key)) throw new Error(`不支持的标的 ${key}`)
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) throw new Error(`${key} 比例必须是 0–100 的整数`)
  }
  for (const symbol of PLAN_SYMBOLS) out[symbol] = ((input as Record<string, number>)[symbol]) ?? 0
  if (PLAN_SYMBOLS.reduce((sum, symbol) => sum + out[symbol], 0) !== 100) throw new Error('三只比例合计必须是 100')
  return out
}
