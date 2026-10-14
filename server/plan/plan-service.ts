import type { AlpacaProvider } from '../providers/alpaca.ts'
import type { FredProvider } from '../providers/fred.ts'
import { fetchFrenchCsv } from '../providers/french.ts'
import { parseFrenchMonthly } from '../dip/allocation.ts'
import { streak, type DcaLogEntry, type DcaPlan, type SqliteDcaPlanRepository } from '../db/dca-plan-repository.ts'
import { easternSessionDate } from '../../src/lib/eastern-session.ts'
import {
  PLAN_SYMBOLS, currentDrawdown, drawdownHistory, monthlyReturns,
  type CurrentDrawdown, type DailyClose, type MonthlyReturn, type PlanSymbol, type ThresholdHistory,
} from './mix.ts'

export interface PlanDrawdown {
  readonly symbol: PlanSymbol
  readonly current: CurrentDrawdown
  readonly history?: readonly ThresholdHistory[]
  /** 历史统计用的是什么数据；代理必须写明。 */
  readonly historySource: string
}

export interface PlanReport {
  readonly currentMonth: string
  readonly plan: DcaPlan | null
  readonly log: readonly DcaLogEntry[]
  readonly streak: number
  readonly recent: Readonly<Record<PlanSymbol, readonly MonthlyReturn[]>>
  /** 长历史代理：SPY ← French 全市场（含分红），QQQ ← 纳斯达克 100 价格指数（不含分红）。SMH 没有免费长历史。 */
  readonly long: Readonly<Partial<Record<PlanSymbol, readonly MonthlyReturn[]>>>
  readonly drawdowns: readonly PlanDrawdown[]
  /** 降级说明：哪一部分没取到。为空表示全部正常。 */
  readonly warnings: readonly string[]
}

interface LongHistory { readonly market: DailyClose[]; readonly ndx: DailyClose[] }
let longCache: { expiresAt: number; promise: Promise<LongHistory> } | undefined

/** French 全市场日收益（Mkt-RF + RF）累乘成总回报指数。 */
function frenchMarketIndex(csv: string): DailyClose[] {
  const table = parseFrenchMonthly(csv)
  const mkt = table.header.indexOf('Mkt-RF')
  const rf = table.header.indexOf('RF')
  let level = 100
  return table.rows.map((row) => {
    level *= 1 + row.values[mkt] + row.values[rf]
    return { date: `${row.month.slice(0, 4)}-${row.month.slice(4, 6)}-${row.month.slice(6, 8)}`, close: level }
  })
}

async function loadLongHistory(fred: FredProvider): Promise<LongHistory> {
  // 长历史一天变一次，缓存 12 小时；失败不缓存，下次请求重试。
  if (!longCache || longCache.expiresAt < Date.now()) {
    const promise = Promise.all([fetchFrenchCsv('F-F_Research_Data_Factors_daily'), fred.getSeries('NASDAQ100', '1986-01-01')])
      .then(([french, ndx]) => ({ market: frenchMarketIndex(french), ndx: ndx.map((row) => ({ date: row.date, close: row.value })) }))
    longCache = { expiresAt: Date.now() + 12 * 3_600_000, promise }
    promise.catch(() => { longCache = undefined })
  }
  return longCache.promise
}

export async function buildPlanReport(repository: SqliteDcaPlanRepository, alpaca: AlpacaProvider, fred: FredProvider, now = new Date()): Promise<PlanReport> {
  const bars = await alpaca.getBars([...PLAN_SYMBOLS], '1Day', new Date('2016-01-01T00:00:00Z'), new Date(now.getTime() - 16 * 60_000))
  if (!bars.status.ok || !bars.data) throw new Error(`行情不可用：${bars.status.message}`)
  const etf = Object.fromEntries(PLAN_SYMBOLS.map((symbol) => [
    symbol, (bars.data![symbol] ?? []).map((bar) => ({ date: bar.timestamp.slice(0, 10), close: bar.close })),
  ])) as Record<PlanSymbol, DailyClose[]>

  const warnings: string[] = []
  let long: LongHistory | undefined
  try {
    long = await loadLongHistory(fred)
  } catch (error) {
    warnings.push(`长历史数据没取到（${error instanceof Error ? error.message : '未知错误'}）：只显示 2016 年以来的统计。`)
  }

  const currentMonth = easternSessionDate(now).slice(0, 7)
  const log = repository.log()
  const historyFor = (symbol: PlanSymbol): Pick<PlanDrawdown, 'history' | 'historySource'> => {
    if (symbol === 'SPY' && long) return { history: drawdownHistory(long.market), historySource: '美国全市场 1926 年起（French 数据库，含分红），代替 SPY' }
    if (symbol === 'QQQ' && long) return { history: drawdownHistory(long.ndx), historySource: '纳斯达克 100 指数 1986 年起（不含分红），代替 QQQ' }
    if (symbol === 'SMH') return { history: drawdownHistory(etf.SMH), historySource: 'SMH 自身 2016 年起；样本很少，只作参考' }
    return { historySource: '长历史没取到' }
  }

  return {
    currentMonth,
    plan: repository.current() ?? null,
    log,
    streak: streak(log.map((entry) => entry.month), currentMonth),
    recent: Object.fromEntries(PLAN_SYMBOLS.map((symbol) => [symbol, monthlyReturns(etf[symbol])])) as Record<PlanSymbol, MonthlyReturn[]>,
    long: long ? { SPY: monthlyReturns(long.market.filter((bar) => bar.date >= '1985-12-01')), QQQ: monthlyReturns(long.ndx) } : {},
    drawdowns: PLAN_SYMBOLS.map((symbol) => ({ symbol, current: currentDrawdown(etf[symbol]), ...historyFor(symbol) })),
    warnings,
  }
}
