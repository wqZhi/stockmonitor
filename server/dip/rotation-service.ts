import type { AlpacaProvider } from '../providers/alpaca.ts'
import type { SqliteRotationRepository } from '../db/rotation-repository.ts'
import {
  ROTATION_RULE_VERSION, ROTATION_START_MONTH, ROTATION_SYMBOLS, decideRotation, monthEndCloses, previousMonth, replayRotation,
  type DailyBar, type RotationPerformance, type RotationStrategy, type RotationWeights,
} from './rotation.ts'

export async function loadRotationBars(provider: AlpacaProvider, now = new Date()): Promise<Record<string, DailyBar[]>> {
  // 12-1 动量要 13 个月末，起点留足余量。
  const result = await provider.getBars([...ROTATION_SYMBOLS], '1Day', new Date(Date.UTC(now.getUTCFullYear() - 2, 0, 1)), new Date(now.getTime() - 16 * 60_000))
  if (!result.status.ok || !result.data) throw new Error(`行情不可用：${result.status.message}`)
  return Object.fromEntries(ROTATION_SYMBOLS.map((symbol) => [
    symbol,
    (result.data![symbol] ?? []).map((bar) => ({ date: bar.timestamp.slice(0, 10), open: bar.open, close: bar.close })),
  ]))
}

const closesOf = (bars: Readonly<Record<string, readonly DailyBar[]>>) =>
  Object.fromEntries(Object.entries(bars).map(([symbol, series]) => [symbol, monthEndCloses(series)]))

/**
 * 补记所有已到期、尚未记录的月份。M 月到期 = 今天已进入 M 月（M−1 月已收完）。
 * 决策只依赖 M−1 月及以前的收盘，晚几天记录结果相同；按月份顺序记，账本不会断。
 */
export function recordDueMonths(repository: SqliteRotationRepository, bars: Readonly<Record<string, readonly DailyBar[]>>, now = new Date()): string[] {
  const current = now.toISOString().slice(0, 7)
  const recorded = new Set(repository.list(ROTATION_RULE_VERSION).map((decision) => decision.month))
  const closes = closesOf(bars)
  const written: string[] = []
  for (let month = ROTATION_START_MONTH; month <= current; month = previousMonth(month, -1)) {
    if (recorded.has(month)) continue
    const signalMonth = previousMonth(month)
    repository.record(ROTATION_RULE_VERSION, month, signalMonth, decideRotation(signalMonth, closes), now.toISOString())
    written.push(month)
  }
  return written
}

export interface RotationReport {
  readonly ruleVersion: string
  readonly startMonth: string
  readonly recordedMonths: readonly string[]
  readonly performance: readonly RotationPerformance[]
  /** 若本月就是月底，下个月会持有什么。月底前会变，只作预览。 */
  readonly preview: { readonly forMonth: string; readonly asOf: string; readonly weights: Readonly<Record<RotationStrategy, RotationWeights>> }
  /** 最近一次已定稿的决策（若有）。 */
  readonly latest?: { readonly month: string; readonly weights: Readonly<Record<RotationStrategy, RotationWeights>> }
}

export function buildRotationReport(repository: SqliteRotationRepository, bars: Readonly<Record<string, readonly DailyBar[]>>, now = new Date()): RotationReport {
  const decisions = repository.list(ROTATION_RULE_VERSION)
  const months = [...new Set(decisions.map((decision) => decision.month))].sort()
  const latestMonth = months.at(-1)
  const current = now.toISOString().slice(0, 7)
  const weightsFor = (month: string) => Object.fromEntries(decisions.filter((decision) => decision.month === month).map((decision) => [decision.strategy, decision.weights])) as Record<RotationStrategy, RotationWeights>
  return {
    ruleVersion: ROTATION_RULE_VERSION,
    startMonth: ROTATION_START_MONTH,
    recordedMonths: months,
    performance: replayRotation(decisions, bars),
    preview: { forMonth: previousMonth(current, -1), asOf: bars.SPY?.at(-1)?.date ?? '', weights: decideRotation(current, closesOf(bars)) },
    ...(latestMonth ? { latest: { month: latestMonth, weights: weightsFor(latestMonth) } } : {}),
  }
}
