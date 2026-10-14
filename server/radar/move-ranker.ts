import { stableHash } from '../lib/stable-hash.ts'

/**
 * `move-v1` — ranks what is moving now, not what rose most over the past year.
 *
 * `rank-v1` scores 12-1 momentum over volatility, and 12-1 momentum by construction
 * credits a move that began eleven months ago. On the session this was written, four of
 * its top six candidates sat in the bottom 3% of the pool for quarterly return: SNDK at
 * percentile 0, INTC at 1, MU at 2, LITE at 3. That is not a defect in the arithmetic —
 * the names that rose most over a year are disproportionately the ones now giving it back.
 *
 * So this detector asks the question the page is actually for: which symbols are doing
 * something *now*. Four readings, all from the same daily bars, all describing the present:
 *
 *   relativeVolume  今日量 ÷ 20 日均量        someone is trading it
 *   return20        20 日涨幅                  short-term direction, not 252-day
 *   proximityToHigh 收盘 ÷ 252 日最高          breaking out versus deep underwater
 *   volatilityExpansion  10 日波动 ÷ 60 日波动  the tempo is changing
 *
 * Score is the mean of the four percentile ranks within the scored pool, which is why
 * scoring happens across the whole set at once rather than per symbol: a percentile has no
 * meaning for one candidate alone.
 *
 * This is UNVALIDATED exactly as `rank-v1` is, with zero forward samples. The argument for
 * it is that it answers the question asked, not that it performs better — nobody knows
 * that yet, and the page must not imply otherwise. It carries its own rule version, its own
 * ledger and its own stop condition, and a later scorecard compares the two directly
 * because both run on the same liquidity pool on the same session.
 */
export const MOVE_RULE_VERSION = 'move-v1' as const

export interface MoveRuleSnapshot {
  readonly version: typeof MOVE_RULE_VERSION
  readonly minHistorySessions: 260
  readonly advSessions: 20
  readonly minAdvUsd: 50_000_000
  readonly relativeVolumeSessions: 20
  readonly returnSessions: 20
  readonly highLookbackSessions: 252
  readonly fastVolatilitySessions: 10
  readonly slowVolatilitySessions: 60
  readonly maxDailyMove: 2
  /** A move still has to be up over the window; this detector ranks strength, not decline. */
  readonly minReturn: 0
}

export function buildMoveRuleSnapshot(): MoveRuleSnapshot {
  return Object.freeze({
    version: MOVE_RULE_VERSION,
    minHistorySessions: 260,
    advSessions: 20,
    minAdvUsd: 50_000_000,
    relativeVolumeSessions: 20,
    returnSessions: 20,
    highLookbackSessions: 252,
    fastVolatilitySessions: 10,
    slowVolatilitySessions: 60,
    maxDailyMove: 2,
    minReturn: 0,
  } as const)
}

export const MOVE_RULES = buildMoveRuleSnapshot()
export const MOVE_RULES_HASH = stableHash(MOVE_RULES)

export type MoveExclusion =
  | 'INSUFFICIENT_HISTORY'
  | 'BAD_PRICE_DATA'
  | 'ILLIQUID'
  | 'CORPORATE_ACTION_ARTIFACT'
  | 'NOT_RISING'

export interface MoveCandidateInput {
  readonly symbol: string
  readonly closes: readonly number[]
  readonly volumes: readonly number[]
}

export interface MoveReadings {
  readonly relativeVolume: number
  readonly return20: number
  readonly proximityToHigh: number
  readonly volatilityExpansion: number
  readonly advUsd: number
}

export interface ScoredMoveCandidate {
  readonly symbol: string
  readonly score: number
  readonly closePrice: number
  readonly readings: MoveReadings
}

export interface MoveExcludedCandidate {
  readonly symbol: string
  readonly reason: MoveExclusion
  readonly detail: string
}

export interface MoveRankingResult {
  readonly ruleVersion: typeof MOVE_RULE_VERSION
  readonly rulesHash: string
  readonly scored: readonly ScoredMoveCandidate[]
  readonly excluded: readonly MoveExcludedCandidate[]
  readonly exclusionCounts: Readonly<Partial<Record<MoveExclusion, number>>>
}

interface Measured {
  readonly symbol: string
  readonly closePrice: number
  readonly readings: MoveReadings
}

export function rankMoveCandidates(
  inputs: readonly MoveCandidateInput[],
  rules: MoveRuleSnapshot = MOVE_RULES,
): MoveRankingResult {
  const measured: Measured[] = []
  const excluded: MoveExcludedCandidate[] = []

  for (const input of inputs) {
    const result = measure(input, rules)
    if ('reason' in result) excluded.push(result)
    else measured.push(result)
  }

  // 分位必须在整批上算：单只标的没有分位
  const pools = {
    relativeVolume: measured.map((entry) => entry.readings.relativeVolume),
    return20: measured.map((entry) => entry.readings.return20),
    proximityToHigh: measured.map((entry) => entry.readings.proximityToHigh),
    volatilityExpansion: measured.map((entry) => entry.readings.volatilityExpansion),
  }
  const scored = measured.map((entry) => ({
    symbol: entry.symbol,
    closePrice: entry.closePrice,
    readings: entry.readings,
    score: (
      percentile(pools.relativeVolume, entry.readings.relativeVolume)
      + percentile(pools.return20, entry.readings.return20)
      + percentile(pools.proximityToHigh, entry.readings.proximityToHigh)
      + percentile(pools.volatilityExpansion, entry.readings.volatilityExpansion)
    ) / 4,
  }))
  scored.sort((left, right) => right.score - left.score || left.symbol.localeCompare(right.symbol))

  const exclusionCounts: Partial<Record<MoveExclusion, number>> = {}
  for (const entry of excluded) exclusionCounts[entry.reason] = (exclusionCounts[entry.reason] ?? 0) + 1
  return { ruleVersion: MOVE_RULE_VERSION, rulesHash: MOVE_RULES_HASH, scored, excluded, exclusionCounts }
}

function measure(input: MoveCandidateInput, rules: MoveRuleSnapshot): Measured | MoveExcludedCandidate {
  const { symbol, closes, volumes } = input
  const n = closes.length
  if (n < rules.minHistorySessions || volumes.length !== n) {
    return {
      symbol, reason: 'INSUFFICIENT_HISTORY',
      detail: `需要 ${rules.minHistorySessions} 根对齐日线，实得 ${n}/${volumes.length}`,
    }
  }
  const window = closes.slice(n - rules.highLookbackSessions - 1)
  if (window.some((close) => !Number.isFinite(close) || close <= 0)
    || volumes.slice(n - rules.relativeVolumeSessions - 1).some((volume) => !Number.isFinite(volume) || volume < 0)) {
    return { symbol, reason: 'BAD_PRICE_DATA', detail: '价格或成交量序列含缺失、零或负值' }
  }

  const advUsd = closes.slice(n - rules.advSessions)
    .reduce((sum, close, index) => sum + close * volumes[n - rules.advSessions + index], 0) / rules.advSessions
  if (advUsd < rules.minAdvUsd) {
    return {
      symbol, reason: 'ILLIQUID',
      detail: `20 日成交额 $${(advUsd / 1e6).toFixed(1)}M < $${rules.minAdvUsd / 1e6}M`,
    }
  }

  // 与 rank-v1 同一条理由：单日 >200% 不是价格变动，是未复权的公司行为
  for (let i = n - rules.highLookbackSessions; i < n; i += 1) {
    const move = closes[i] / closes[i - 1] - 1
    if (move > rules.maxDailyMove) {
      return {
        symbol, reason: 'CORPORATE_ACTION_ARTIFACT',
        detail: `单日 +${(move * 100).toFixed(0)}% 超过 ${rules.maxDailyMove * 100}%，判为复权缺陷`,
      }
    }
  }

  const return20 = closes[n - 1] / closes[n - 1 - rules.returnSessions] - 1
  if (return20 <= rules.minReturn) {
    return {
      symbol, reason: 'NOT_RISING',
      detail: `${rules.returnSessions} 日涨幅 ${(return20 * 100).toFixed(0)}%，该窗口内并未上行`,
    }
  }

  const averageVolume = volumes.slice(n - 1 - rules.relativeVolumeSessions, n - 1)
    .reduce((sum, volume) => sum + volume, 0) / rules.relativeVolumeSessions
  const high = Math.max(...closes.slice(n - rules.highLookbackSessions))
  const dailyReturns: number[] = []
  for (let i = n - rules.slowVolatilitySessions; i < n; i += 1) dailyReturns.push(closes[i] / closes[i - 1] - 1)
  const slowVolatility = standardDeviation(dailyReturns)
  const fastVolatility = standardDeviation(dailyReturns.slice(-rules.fastVolatilitySessions))
  if (slowVolatility <= 0 || averageVolume <= 0 || high <= 0) {
    return { symbol, reason: 'BAD_PRICE_DATA', detail: '波动率、均量或年内高点为零，无法计算' }
  }

  return {
    symbol,
    closePrice: closes[n - 1],
    readings: {
      relativeVolume: volumes[n - 1] / averageVolume,
      return20,
      proximityToHigh: closes[n - 1] / high,
      volatilityExpansion: fastVolatility / slowVolatility,
      advUsd,
    },
  }
}

export function percentile(values: readonly number[], value: number): number {
  if (values.length === 0) return 0
  return (values.filter((other) => other <= value).length / values.length) * 100
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1))
}
