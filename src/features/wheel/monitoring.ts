import type { WheelStrategy } from '../../api/wheel.ts'

const CONTRACT_SIZE = 100
const BPS_SCALE = 10_000n
const STALE_AFTER_MS = 24 * 60 * 60 * 1_000
const FUTURE_TOLERANCE_MS = 5 * 60 * 1_000

export type WheelMonitoringDiscipline = 'ON_PLAN' | 'DEVIATED' | 'REVIEW_NEEDED'
export type WheelMonitoringUnderlyingSource = 'MANUAL' | 'ALPACA_INDICATIVE'

export type WheelMonitoringFlagCode =
  | 'PROFIT_TARGET_REACHED'
  | 'STRIKE_CROSSED'
  | 'EXPIRY_NEAR'
  | 'EXPIRY_DUE'
  | 'OPTION_MARK_UNKNOWN'
  | 'DTE_UNKNOWN'
  | 'MARKET_DATA_UNKNOWN'
  | 'MARKET_DATA_STALE'
  | 'MARKET_DATA_FUTURE'
  | 'SHARE_COST_UNKNOWN'
  | 'DISCIPLINE_DEVIATED'
  | 'DISCIPLINE_REVIEW'
  | 'DISCIPLINE_UNKNOWN'
  | 'ON_TRACK'

export interface WheelMonitoringInput {
  readonly strategy: WheelStrategy
  readonly contracts: number
  readonly openOptionPriceCents: number
  readonly openingFeesCents: number
  readonly strikePriceCents: number
  readonly shareCostCents?: number
  readonly profitTargetPriceCents: number
  readonly currentUnderlyingPriceCents: number
  readonly optionMarkPriceCents?: number
  readonly estimatedCloseFeesCents?: number
  readonly dteRemaining?: number
  readonly marketDataAt?: string
  readonly underlyingSource?: WheelMonitoringUnderlyingSource
  readonly disciplineStatus?: WheelMonitoringDiscipline
}

export interface WheelMonitoringFlag {
  readonly code: WheelMonitoringFlagCode
  readonly severity: 'INFO' | 'REVIEW' | 'UNKNOWN'
  readonly label: string
  readonly detail: string
}

export interface WheelMonitoringResult {
  readonly optionUnrealizedPnlCents: number | null
  readonly stockUnrealizedPnlCents: number | null
  readonly combinedUnrealizedPnlCents: number | null
  readonly targetProgressBps: number | null
  /** Signed distance: positive is above the strike; negative is below it. */
  readonly strikeDistanceBps: number
  readonly flags: readonly WheelMonitoringFlag[]
}

export function calculateWheelMonitoring(input: WheelMonitoringInput, now: Date = new Date()): WheelMonitoringResult {
  validateInput(input, now)
  const shares = toSafeNumber(BigInt(input.contracts) * BigInt(CONTRACT_SIZE), 'shares')
  const closeFeesCents = input.estimatedCloseFeesCents ?? 0
  const optionUnrealizedPnlCents = input.optionMarkPriceCents === undefined
    ? null
    : toSafeNumber(
      BigInt(input.openOptionPriceCents - input.optionMarkPriceCents) * BigInt(shares)
        - BigInt(input.openingFeesCents)
        - BigInt(closeFeesCents),
      'optionUnrealizedPnlCents',
    )
  const stockUnrealizedPnlCents = input.strategy !== 'COVERED_CALL' || input.shareCostCents === undefined
    ? null
    : toSafeNumber(
      BigInt(input.currentUnderlyingPriceCents - input.shareCostCents) * BigInt(shares),
      'stockUnrealizedPnlCents',
    )
  const combinedUnrealizedPnlCents = input.strategy === 'CASH_SECURED_PUT'
    ? optionUnrealizedPnlCents
    : optionUnrealizedPnlCents === null || stockUnrealizedPnlCents === null
      ? null
      : toSafeNumber(BigInt(optionUnrealizedPnlCents) + BigInt(stockUnrealizedPnlCents), 'combinedUnrealizedPnlCents')
  const targetProgressBps = targetProgress(input)
  const strikeDistanceBps = ratioBps(
    input.currentUnderlyingPriceCents - input.strikePriceCents,
    input.strikePriceCents,
    'strikeDistanceBps',
  )
  const flags = monitoringFlags(input, now)

  return Object.freeze({
    optionUnrealizedPnlCents,
    stockUnrealizedPnlCents,
    combinedUnrealizedPnlCents,
    targetProgressBps,
    strikeDistanceBps,
    flags: Object.freeze(flags),
  })
}

function targetProgress(input: WheelMonitoringInput): number | null {
  if (input.optionMarkPriceCents === undefined) return null
  const targetRangeCents = input.openOptionPriceCents - input.profitTargetPriceCents
  if (targetRangeCents <= 0) return null
  return ratioBps(
    input.openOptionPriceCents - input.optionMarkPriceCents,
    targetRangeCents,
    'targetProgressBps',
  )
}

function monitoringFlags(input: WheelMonitoringInput, now: Date): WheelMonitoringFlag[] {
  const flags: WheelMonitoringFlag[] = []
  const add = (code: WheelMonitoringFlagCode, severity: WheelMonitoringFlag['severity'], label: string, detail: string) => {
    flags.push(Object.freeze({ code, severity, label, detail }))
  }

  if (input.optionMarkPriceCents !== undefined
    && input.optionMarkPriceCents <= input.profitTargetPriceCents
    && input.openOptionPriceCents > input.profitTargetPriceCents) {
    add('PROFIT_TARGET_REACHED', 'INFO', '观察目标已到达', '当前期权标记价已达到记录中的收益观察目标。')
  }
  const strikeCrossed = input.strategy === 'CASH_SECURED_PUT'
    ? input.currentUnderlyingPriceCents <= input.strikePriceCents
    : input.currentUnderlyingPriceCents >= input.strikePriceCents
  if (strikeCrossed) {
    add('STRIKE_CROSSED', 'REVIEW', '标的位于行权价触发侧', '当前标的价格位于该策略的行权价触发侧，仅作状态记录。')
  }
  if (input.optionMarkPriceCents === undefined) {
    add('OPTION_MARK_UNKNOWN', 'UNKNOWN', '期权标记价未知', '缺少当前期权标记价，期权损益与目标进度暂不可计算。')
  }
  if (input.dteRemaining === undefined) {
    add('DTE_UNKNOWN', 'UNKNOWN', '剩余天数未知', '缺少剩余到期天数，时间状态暂不可判断。')
  } else if (input.dteRemaining === 0) {
    add('EXPIRY_DUE', 'REVIEW', '到期日状态', '记录显示剩余到期天数为 0，需要复核最终状态。')
  } else if (input.dteRemaining <= 7) {
    add('EXPIRY_NEAR', 'REVIEW', '临近到期', `记录显示剩余 ${input.dteRemaining} 天，时间敏感度较高。`)
  }

  if (!input.marketDataAt) {
    add('MARKET_DATA_UNKNOWN', 'UNKNOWN', '行情时间未知', '缺少行情来源时间，本次观察不能视为实时确认。')
  } else {
    const ageMs = now.getTime() - new Date(input.marketDataAt).getTime()
    if (ageMs < -FUTURE_TOLERANCE_MS) {
      add('MARKET_DATA_FUTURE', 'REVIEW', '行情时间晚于当前时间', '行情时间超出允许的时钟偏差，需要复核数据时间。')
    } else if (ageMs > STALE_AFTER_MS) {
      add('MARKET_DATA_STALE', 'REVIEW', '行情时间已过期', '行情时间已超过 24 小时，计算仅代表历史观察。')
    }
  }

  if (input.strategy === 'COVERED_CALL' && input.shareCostCents === undefined) {
    add('SHARE_COST_UNKNOWN', 'UNKNOWN', '持股成本未知', '缺少持股成本，股票与组合未实现损益暂不可计算。')
  }
  if (input.disciplineStatus === 'DEVIATED') {
    add('DISCIPLINE_DEVIATED', 'REVIEW', '计划执行出现偏离', '本次记录标记为计划执行与原记录存在偏离。')
  } else if (input.disciplineStatus === 'REVIEW_NEEDED') {
    add('DISCIPLINE_REVIEW', 'REVIEW', '计划执行待复盘', '本次记录标记为需要复盘计划执行情况。')
  } else if (input.disciplineStatus === undefined) {
    add('DISCIPLINE_UNKNOWN', 'UNKNOWN', '计划执行未记录', '本次观察未记录计划执行情况。')
  }
  if (flags.length === 0) {
    add('ON_TRACK', 'INFO', '未触发额外观察标签', '当前输入未触发目标、价格、时间或数据质量标签。')
  }
  return flags
}

function validateInput(input: WheelMonitoringInput, now: Date): void {
  if (input.strategy !== 'CASH_SECURED_PUT' && input.strategy !== 'COVERED_CALL') {
    throw new TypeError('strategy 无效。')
  }
  positiveInteger(input.contracts, 'contracts')
  nonNegativeInteger(input.openOptionPriceCents, 'openOptionPriceCents')
  nonNegativeInteger(input.openingFeesCents, 'openingFeesCents')
  positiveInteger(input.strikePriceCents, 'strikePriceCents')
  positiveInteger(input.currentUnderlyingPriceCents, 'currentUnderlyingPriceCents')
  nonNegativeInteger(input.profitTargetPriceCents, 'profitTargetPriceCents')
  if (input.profitTargetPriceCents > input.openOptionPriceCents) {
    throw new RangeError('profitTargetPriceCents 不能高于 openOptionPriceCents。')
  }
  optionalPositiveInteger(input.shareCostCents, 'shareCostCents')
  optionalNonNegativeInteger(input.optionMarkPriceCents, 'optionMarkPriceCents')
  optionalNonNegativeInteger(input.estimatedCloseFeesCents, 'estimatedCloseFeesCents')
  optionalNonNegativeInteger(input.dteRemaining, 'dteRemaining')
  if (input.dteRemaining !== undefined && input.dteRemaining > 365) throw new RangeError('dteRemaining 不能超过 365。')
  if (!Number.isFinite(now.getTime())) throw new TypeError('now 必须是有效时间。')
  if (input.marketDataAt !== undefined && !Number.isFinite(new Date(input.marketDataAt).getTime())) {
    throw new TypeError('marketDataAt 必须是有效时间。')
  }
  if (input.underlyingSource !== undefined
    && input.underlyingSource !== 'MANUAL'
    && input.underlyingSource !== 'ALPACA_INDICATIVE') {
    throw new TypeError('underlyingSource 无效。')
  }
  if (input.disciplineStatus !== undefined
    && input.disciplineStatus !== 'ON_PLAN'
    && input.disciplineStatus !== 'DEVIATED'
    && input.disciplineStatus !== 'REVIEW_NEEDED') {
    throw new TypeError('disciplineStatus 无效。')
  }
}

function positiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${field} 必须是正的安全整数。`)
}

function nonNegativeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${field} 必须是非负安全整数。`)
}

function optionalPositiveInteger(value: number | undefined, field: string): void {
  if (value !== undefined) positiveInteger(value, field)
}

function optionalNonNegativeInteger(value: number | undefined, field: string): void {
  if (value !== undefined) nonNegativeInteger(value, field)
}

function ratioBps(numerator: number, denominator: number, field: string): number {
  if (denominator <= 0) throw new RangeError(`${field} 的分母必须为正数。`)
  return toSafeNumber((BigInt(numerator) * BPS_SCALE) / BigInt(denominator), field)
}

function toSafeNumber(value: bigint, field: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`${field} 超出安全整数范围。`)
  }
  return Number(value)
}
