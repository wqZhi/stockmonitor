/**
 * 定投 + 回撤加码。与其余五个工作区完全隔离：不读规则配置、不写数据库、不参与任何投票。
 *
 * 公平对照：两种策略每月拿到同一笔预算。
 * - 纯定投：每月第一个交易日全部买入。
 * - 加码：每月买入 (1 − RESERVE_SHARE)，其余进储备；回撤首次穿过某一档时动用储备。
 * 期末加码策略的价值 = 持仓市值 + 没花出去的储备。储备按 3 个月国库券利率（FRED DTB3）
 * 逐日计息；取不到利率时按 0 计，并由页面明示。
 *
 * 档位与储备比例在看回测结果之前定下，没有调参。改它们等于换一个策略，旧回测结果不再适用。
 */

export const DIP_SYMBOLS = ['SPY', 'QQQ', 'SMH'] as const
export type DipSymbol = typeof DIP_SYMBOLS[number]
/** NDX = FRED 的纳斯达克 100 价格指数（1986 起，不含分红），只用于长历史回测。 */
export type DipSeries = DipSymbol | 'NDX'

/** 距 252 日最高收盘价的回撤档位（%）。SMH 波动约为 SPY 的两倍，档位相应加深。 */
export const DIP_TIERS: Readonly<Record<DipSeries, readonly number[]>> = {
  SPY: [10, 20, 30],
  QQQ: [10, 20, 30],
  NDX: [10, 20, 30],
  SMH: [20, 30, 40],
}

/** 每月预算中留作加仓储备的比例。 */
export const RESERVE_SHARE = 0.2
export const LOOKBACK_SESSIONS = 252
const MONTHLY_BUDGET = 1_000

export interface DailyClose { readonly date: string; readonly close: number }
/** 年化利率（%），按日期升序。 */
export interface DailyRate { readonly date: string; readonly value: number }

export interface DipEvent {
  readonly date: string
  readonly tier: number
  readonly drawdownPct: number
  readonly amount: number
}

export type DipAction = 'ADD' | 'IN_TIER' | 'NORMAL'

export interface DipToday {
  readonly date: string
  readonly close: number
  readonly high: number
  readonly drawdownPct: number
  readonly action: DipAction
  /** 本轮下跌已触发的档数（创新高后归零）。 */
  readonly tiersTriggered: number
  readonly lastEvent?: DipEvent
  readonly nextTierPct?: number
  readonly nextTierPrice?: number
  /** 若今天就按策略执行，储备里有多少比例会被动用（ADD 时才有）。 */
  readonly deployShareOfReserve?: number
}

export interface DipBacktest {
  readonly start: string
  readonly end: string
  readonly months: number
  readonly contributed: number
  readonly dcaValue: number
  readonly dipValue: number
  /** 加码相对纯定投的期末价值差（%）。正 = 加码多赚。 */
  readonly edgePct: number
  readonly idleCash: number
  /** 储备累计获得的利息。 */
  readonly interestEarned: number
  readonly events: readonly DipEvent[]
}

export interface DipSymbolReport {
  readonly symbol: DipSeries
  readonly tiers: readonly number[]
  readonly today: DipToday
  readonly backtest: DipBacktest
}

const round = (value: number, digits = 2) => Number(value.toFixed(digits))

export function runDipPlan(symbol: DipSeries, closes: readonly DailyClose[], cashRates: readonly DailyRate[] = []): DipSymbolReport {
  if (closes.length <= LOOKBACK_SESSIONS) {
    throw new Error(`${symbol} 只有 ${closes.length} 根日线，至少需要 ${LOOKBACK_SESSIONS + 1} 根`)
  }
  const tiers = DIP_TIERS[symbol]
  let dcaShares = 0
  let dipShares = 0
  let reserve = 0
  let interestEarned = 0
  let rate = 0
  let rateIndex = 0
  let contributed = 0
  let months = 0
  let triggered = 0
  let high = 0
  const events: DipEvent[] = []
  let deployShareToday: number | undefined

  for (let index = LOOKBACK_SESSIONS; index < closes.length; index += 1) {
    const { date, close } = closes[index]
    // ponytail: O(n·252) 窗口扫描，三只标的十年日线约 60 万次比较，够用；要更长历史再换单调队列。
    high = Math.max(...closes.slice(index - LOOKBACK_SESSIONS + 1, index + 1).map((bar) => bar.close))
    const drawdownPct = (close / high - 1) * 100

    // 利率前向填充：用不晚于当天的最近一次观测。
    while (rateIndex < cashRates.length && cashRates[rateIndex].date <= date) rate = cashRates[rateIndex++].value
    if (index > LOOKBACK_SESSIONS) {
      const days = (Date.parse(date) - Date.parse(closes[index - 1].date)) / 86_400_000
      const interest = reserve * (rate / 100) * (days / 365)
      reserve += interest
      interestEarned += interest
    }

    if (index === LOOKBACK_SESSIONS || date.slice(0, 7) !== closes[index - 1].date.slice(0, 7)) {
      months += 1
      contributed += MONTHLY_BUDGET
      dcaShares += MONTHLY_BUDGET / close
      dipShares += MONTHLY_BUDGET * (1 - RESERVE_SHARE) / close
      reserve += MONTHLY_BUDGET * RESERVE_SHARE
    }

    if (close >= high) triggered = 0
    deployShareToday = undefined
    while (triggered < tiers.length && drawdownPct <= -tiers[triggered]) {
      // 第 i 档动用剩余储备的 1/(剩余档数)：三档依次是 1/3、1/2、全部。
      const share = 1 / (tiers.length - triggered)
      const amount = reserve * share
      dipShares += amount / close
      reserve -= amount
      triggered += 1
      events.push({ date, tier: triggered, drawdownPct: round(drawdownPct), amount: round(amount) })
      if (index === closes.length - 1) deployShareToday = 1 - (1 - (deployShareToday ?? 0)) * (1 - share)
    }
  }

  const last = closes[closes.length - 1]
  const drawdownPct = (last.close / high - 1) * 100
  const lastEvent = events.at(-1)
  const nextTierPct = tiers[triggered]
  const dcaValue = dcaShares * last.close
  const dipValue = dipShares * last.close + reserve

  return {
    symbol,
    tiers,
    today: {
      date: last.date,
      close: last.close,
      high: round(high),
      drawdownPct: round(drawdownPct),
      action: lastEvent?.date === last.date ? 'ADD' : triggered > 0 ? 'IN_TIER' : 'NORMAL',
      tiersTriggered: triggered,
      ...(triggered > 0 && lastEvent ? { lastEvent } : {}),
      ...(nextTierPct !== undefined ? { nextTierPct, nextTierPrice: round(high * (1 - nextTierPct / 100)) } : {}),
      ...(deployShareToday !== undefined ? { deployShareOfReserve: round(deployShareToday, 4) } : {}),
    },
    backtest: {
      start: closes[LOOKBACK_SESSIONS].date,
      end: last.date,
      months,
      contributed,
      dcaValue: round(dcaValue),
      dipValue: round(dipValue),
      edgePct: round((dipValue / dcaValue - 1) * 100),
      idleCash: round(reserve),
      interestEarned: round(interestEarned),
      events,
    },
  }
}

export interface DipReport {
  readonly generatedAt: string
  readonly reserveShare: number
  readonly lookbackSessions: number
  /** 储备计息来源；null = 没取到利率，按 0 计。 */
  readonly cashRateSource: 'DTB3' | null
  readonly symbols: readonly DipSymbolReport[]
  /** 1986 年起的纳斯达克 100 长历史回测；取不到时为 undefined，原因在 longHistoryError。 */
  readonly longHistory?: DipSymbolReport
  readonly longHistoryError?: string
}

export function buildDipReport(
  bars: Readonly<Record<string, readonly { readonly timestamp: string; readonly close: number }[]>>,
  extras: { readonly cashRates?: readonly DailyRate[]; readonly ndx?: readonly DailyRate[]; readonly longHistoryError?: string } = {},
  now = new Date(),
): DipReport {
  const cashRates = extras.cashRates ?? []
  return {
    generatedAt: now.toISOString(),
    reserveShare: RESERVE_SHARE,
    lookbackSessions: LOOKBACK_SESSIONS,
    cashRateSource: cashRates.length > 0 ? 'DTB3' : null,
    symbols: DIP_SYMBOLS.map((symbol) => runDipPlan(
      symbol,
      (bars[symbol] ?? []).map((bar) => ({ date: bar.timestamp.slice(0, 10), close: bar.close })),
      cashRates,
    )),
    ...(extras.ndx
      ? { longHistory: runDipPlan('NDX', extras.ndx.map(({ date, value }) => ({ date, close: value })), cashRates) }
      : { longHistoryError: extras.longHistoryError ?? '未请求' }),
  }
}
