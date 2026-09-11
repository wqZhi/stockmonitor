/**
 * Pre-committed exit rules, evaluated against a price series.
 *
 * The system stores and checks the rule the user wrote down; it never proposes one.
 * Which stop width best preserves the right tail is an open research question — no
 * backtest here has answered it, and a default printed on screen would be read as
 * an answer. So the parameters come from the user and this module only reports
 * whether what they committed to has happened.
 *
 * Insufficient history is its own outcome. Reporting NOT_TRIGGERED when the moving
 * average cannot be computed would silently disarm the rule while the page still
 * looked healthy.
 */

export type ExitRule =
  | { readonly kind: 'HARD_STOP_PCT'; readonly dropPct: number }
  | { readonly kind: 'TRAILING_HIGH_PCT'; readonly dropPct: number }
  | { readonly kind: 'BELOW_SMA'; readonly sessions: number; readonly consecutive: number }
  | { readonly kind: 'NONE' }

export const EXIT_RULE_KINDS = ['HARD_STOP_PCT', 'TRAILING_HIGH_PCT', 'BELOW_SMA', 'NONE'] as const

export type ExitEvaluation =
  | { readonly status: 'TRIGGERED'; readonly reason: string; readonly sessionIndex: number }
  | { readonly status: 'NOT_TRIGGERED'; readonly reason: string }
  | { readonly status: 'INSUFFICIENT_DATA'; readonly reason: string }

export interface EvaluateExitRuleInput {
  readonly rule: ExitRule
  readonly entryPrice: number
  /** Full ascending close series, including history before entry (BELOW_SMA needs it). */
  readonly closes: readonly number[]
  /** Index in `closes` of the entry session. */
  readonly entryIndex: number
}

/** Validates a rule as it arrives from the user or from stored JSON. Throws on anything unusable. */
export function parseExitRule(value: unknown): ExitRule {
  if (!value || typeof value !== 'object') throw new Error('exit rule must be an object')
  const raw = value as Record<string, unknown>
  switch (raw.kind) {
    case 'NONE':
      return { kind: 'NONE' }
    case 'HARD_STOP_PCT':
    case 'TRAILING_HIGH_PCT': {
      const dropPct = raw.dropPct
      if (typeof dropPct !== 'number' || !Number.isFinite(dropPct) || dropPct <= 0 || dropPct >= 100) {
        throw new Error('dropPct must be a number in (0, 100)')
      }
      return { kind: raw.kind, dropPct }
    }
    case 'BELOW_SMA': {
      const { sessions, consecutive } = raw
      if (!Number.isInteger(sessions) || (sessions as number) < 5 || (sessions as number) > 250) {
        throw new Error('sessions must be an integer between 5 and 250')
      }
      if (!Number.isInteger(consecutive) || (consecutive as number) < 1 || (consecutive as number) > 20) {
        throw new Error('consecutive must be an integer between 1 and 20')
      }
      return { kind: 'BELOW_SMA', sessions: sessions as number, consecutive: consecutive as number }
    }
    default:
      throw new Error(`unknown exit rule kind: ${String(raw.kind)}`)
  }
}

export function evaluateExitRule(input: EvaluateExitRuleInput): ExitEvaluation {
  const { rule, entryPrice, closes, entryIndex } = input
  if (rule.kind === 'NONE') {
    return { status: 'NOT_TRIGGERED', reason: '该承诺未设价格出场规则，只按论点复核退出' }
  }
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    return { status: 'INSUFFICIENT_DATA', reason: '进场价缺失或非正数' }
  }
  if (entryIndex < 0 || entryIndex >= closes.length) {
    return { status: 'INSUFFICIENT_DATA', reason: '进场日不在价格序列内' }
  }
  if (closes.some((close) => !Number.isFinite(close) || close <= 0)) {
    return { status: 'INSUFFICIENT_DATA', reason: '价格序列含缺失或非正数' }
  }

  if (rule.kind === 'HARD_STOP_PCT') {
    const floor = entryPrice * (1 - rule.dropPct / 100)
    for (let i = entryIndex; i < closes.length; i += 1) {
      if (closes[i] <= floor) {
        return { status: 'TRIGGERED', sessionIndex: i, reason: `收盘 ${closes[i].toFixed(2)} 跌破认赔线 ${floor.toFixed(2)}（自进场 -${rule.dropPct}%）` }
      }
    }
    return { status: 'NOT_TRIGGERED', reason: `认赔线 ${floor.toFixed(2)}（自进场 -${rule.dropPct}%）未触发` }
  }

  if (rule.kind === 'TRAILING_HIGH_PCT') {
    let peak = entryPrice
    for (let i = entryIndex; i < closes.length; i += 1) {
      peak = Math.max(peak, closes[i])
      const floor = peak * (1 - rule.dropPct / 100)
      if (closes[i] <= floor) {
        return { status: 'TRIGGERED', sessionIndex: i, reason: `收盘 ${closes[i].toFixed(2)} 自进场后最高 ${peak.toFixed(2)} 回撤超 ${rule.dropPct}%` }
      }
    }
    return { status: 'NOT_TRIGGERED', reason: `自进场后最高 ${peak.toFixed(2)}，回撤未达 ${rule.dropPct}%` }
  }

  // BELOW_SMA：均线需要进场日之前的历史；不足时明确报数据不足，不能算成“未触发”
  if (entryIndex < rule.sessions - 1) {
    return {
      status: 'INSUFFICIENT_DATA',
      reason: `${rule.sessions} 日均线需要进场日前至少 ${rule.sessions - 1} 根历史，当前只有 ${entryIndex} 根`,
    }
  }
  let streak = 0
  for (let i = entryIndex; i < closes.length; i += 1) {
    let sum = 0
    for (let j = i - rule.sessions + 1; j <= i; j += 1) sum += closes[j]
    const sma = sum / rule.sessions
    streak = closes[i] < sma ? streak + 1 : 0
    if (streak >= rule.consecutive) {
      return {
        status: 'TRIGGERED',
        sessionIndex: i,
        reason: `收盘连续 ${rule.consecutive} 日低于 ${rule.sessions} 日均线（最新均线 ${sma.toFixed(2)}）`,
      }
    }
  }
  return { status: 'NOT_TRIGGERED', reason: `未连续 ${rule.consecutive} 日低于 ${rule.sessions} 日均线（当前连续 ${streak} 日）` }
}
