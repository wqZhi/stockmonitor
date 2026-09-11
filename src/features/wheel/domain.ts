import type {
  WheelEventCheck,
  WheelLegEvent,
  WheelLegInput,
  WheelLegStatus,
  WheelStrategy,
} from '../../api/wheel.ts'

export type WheelCheckSeverity = 'BLOCK' | 'WARN' | 'PASS' | 'UNKNOWN'
export type WheelEvaluationStatus = 'READY' | 'REVIEW' | 'BLOCKED'

export interface WheelRuleSettings {
  readonly dteMin: number
  readonly dteMax: number
  readonly deltaMinBps: number
  readonly deltaMaxBps: number
  readonly ivMinBps: number
  readonly ivMaxBps: number
  readonly profitTargetBps: number
}

export const DEFAULT_WHEEL_RULE_SETTINGS: WheelRuleSettings = Object.freeze({
  dteMin: 30, dteMax: 45, deltaMinBps: 1_500, deltaMaxBps: 2_500,
  ivMinBps: 2_000, ivMaxBps: 3_500, profitTargetBps: 5_000,
})

export interface WheelCheck {
  readonly code: string
  readonly severity: WheelCheckSeverity
  readonly label: string
  readonly detail: string
}

export interface WheelCalculation {
  readonly strategy: WheelStrategy
  readonly contracts: number
  readonly sharesRequired: number
  readonly grossPremiumCents: number
  readonly netPremiumCents: number
  readonly collateralCents: number
  readonly breakevenPriceCents: number
  readonly assignmentCostCents: number
  readonly profitTargetPriceCents: number
  readonly simpleAnnualizedBps: number | null
  readonly maxProfitCents: number | null
  readonly theoreticalMaxLossCents: number
}

export interface WheelEvaluation {
  readonly status: WheelEvaluationStatus
  readonly ready: boolean
  readonly checks: readonly WheelCheck[]
  readonly calculation: WheelCalculation | null
  readonly ruleVersion: string
}

const RULE_VERSION = 'wheel-paper-v1'
const CONTRACT_SIZE = 100

export function calculateWheelLeg(input: WheelLegInput, settings: WheelRuleSettings = DEFAULT_WHEEL_RULE_SETTINGS): WheelCalculation {
  const contracts = safePositiveInteger(input.contracts, 'contracts')
  const sharesRequired = contracts * CONTRACT_SIZE
  const premiumCents = safeNonNegativeInteger(input.optionPriceCents, 'optionPriceCents')
  const feesCents = safeNonNegativeInteger(input.feesCents, 'feesCents')
  const grossPremiumCents = safeMultiply(premiumCents, sharesRequired, 'grossPremiumCents')
  const netPremiumCents = grossPremiumCents - feesCents
  const profitTargetPriceCents = Math.max(0, Math.floor(premiumCents * settings.profitTargetBps / 10_000))

  if (input.strategy === 'CASH_SECURED_PUT') {
    const collateralCents = safeMultiply(safePositiveInteger(input.strikePriceCents, 'strikePriceCents'), sharesRequired, 'collateralCents')
    const breakevenPriceCents = safePositiveInteger(input.strikePriceCents, 'strikePriceCents') - premiumCents
    return Object.freeze({
      strategy: input.strategy, contracts, sharesRequired, grossPremiumCents, netPremiumCents,
      collateralCents, breakevenPriceCents, assignmentCostCents: breakevenPriceCents,
      profitTargetPriceCents, simpleAnnualizedBps: annualizedBps(netPremiumCents, collateralCents, input.dte),
      maxProfitCents: netPremiumCents,
      theoreticalMaxLossCents: Math.max(0, collateralCents - grossPremiumCents + feesCents),
    })
  }

  const shareCostCents = safePositiveInteger(input.shareCostCents ?? 0, 'shareCostCents')
  const collateralCents = safeMultiply(shareCostCents, sharesRequired, 'collateralCents')
  const breakevenPriceCents = shareCostCents - premiumCents
  const maxProfitCents = safeMultiply(safePositiveInteger(input.strikePriceCents, 'strikePriceCents') - shareCostCents, sharesRequired, 'maxProfitCents') + netPremiumCents
  return Object.freeze({
    strategy: input.strategy, contracts, sharesRequired, grossPremiumCents, netPremiumCents,
    collateralCents, breakevenPriceCents, assignmentCostCents: breakevenPriceCents,
    profitTargetPriceCents, simpleAnnualizedBps: annualizedBps(netPremiumCents, collateralCents, input.dte),
    maxProfitCents, theoreticalMaxLossCents: Math.max(0, collateralCents - netPremiumCents),
  })
}

export function evaluateWheelLeg(
  input: WheelLegInput,
  now: Date = new Date(),
  settings: WheelRuleSettings = DEFAULT_WHEEL_RULE_SETTINGS,
): WheelEvaluation {
  const checks: WheelCheck[] = []
  const add = (code: string, severity: WheelCheckSeverity, label: string, detail: string) => {
    checks.push(Object.freeze({ code, severity, label, detail }))
  }

  const numericFields: readonly [keyof WheelLegInput, string, boolean][] = [
    ['contracts', '合约数量', true], ['underlyingPriceCents', '标的价格', true], ['strikePriceCents', '行权价', true],
    ['optionPriceCents', '期权权利金', true], ['bidCents', '买价', false], ['askCents', '卖价', false], ['limitPriceCents', '限价', false],
    ['feesCents', '费用', false], ['dte', 'DTE', true],
  ]
  for (const [field, label, positive] of numericFields) {
    const value = input[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) add(field.toUpperCase(), 'BLOCK', label, '必须是安全整数。')
    else if (positive ? value <= 0 : value < 0) add(field.toUpperCase(), 'BLOCK', label, positive ? '必须是正数。' : '不能是负数。')
  }

  if (input.strategy !== 'CASH_SECURED_PUT' && input.strategy !== 'COVERED_CALL') {
    add('STRATEGY', 'BLOCK', '策略类型', '策略类型无效。')
  }
  if (input.standardContractConfirmed !== true) add('CONTRACT_SIZE', 'UNKNOWN', '标准合约', '未由行情确认合约乘数；本地模拟按标准 100 股估算。')
  if (input.bidCents === 0 || input.askCents === 0) add('QUOTE', 'UNKNOWN', '买卖价差', '未填写完整 Bid / Ask；本地模拟仍可记录。')
  else if (input.bidCents > input.askCents) add('QUOTE', 'BLOCK', '买卖价差', '买价不能高于卖价。')
  if (input.limitPriceCents === 0) add('LIMIT', 'UNKNOWN', '限价位置', '未单独记录限价，将以权利金作为本地模拟成交价。')
  else if (input.bidCents > 0 && input.askCents > 0 && (input.limitPriceCents < input.bidCents || input.limitPriceCents > input.askCents)) add('LIMIT', 'WARN', '限价位置', '限价不在当前买卖价区间内，请人工复核。')
  if (input.strategy === 'CASH_SECURED_PUT') {
    if (input.coverageConfirmed !== true) add('CASH_COVERAGE', 'UNKNOWN', '现金覆盖', '尚未连接账户确认现金覆盖；保存为本地模拟记录。')
  } else {
    const required = Math.max(0, Math.trunc(input.contracts || 0)) * CONTRACT_SIZE
    if (!Number.isSafeInteger(input.sharesHeld) || (input.sharesHeld ?? 0) < required) add('SHARE_COVERAGE', 'BLOCK', '股票覆盖', `需要至少 ${required} 股可交付股票。`)
    if (!Number.isSafeInteger(input.shareCostCents) || (input.shareCostCents ?? 0) <= 0) add('SHARE_COST', 'BLOCK', '持仓成本', '覆盖式 Call 需要每股成本。')
  }
  if (input.assignmentPlanConfirmed !== true) add('ASSIGNMENT_PLAN', 'UNKNOWN', '指派计划', '尚未记录被指派或被叫走后的计划。')

  const absDelta = Math.abs(input.deltaBps)
  if (input.deltaBps === 0) add('DELTA', 'UNKNOWN', 'Delta', '未填写 Delta，不能判断概率区间。')
  else if (!Number.isSafeInteger(input.deltaBps)) add('DELTA', 'BLOCK', 'Delta', 'Delta 必须是安全整数基点。')
  else if (input.strategy === 'CASH_SECURED_PUT' ? input.deltaBps >= 0 : input.deltaBps <= 0) add('DELTA_DIRECTION', 'BLOCK', 'Delta 方向', 'CSP Delta 应为负，CC Delta 应为正。')
  else if (absDelta < settings.deltaMinBps || absDelta > settings.deltaMaxBps) add('DELTA', 'WARN', 'Delta', `当前 ${formatBps(input.deltaBps)}，不在建议区间 ${formatBps(settings.deltaMinBps)}–${formatBps(settings.deltaMaxBps)}。`)
  else add('DELTA', 'PASS', 'Delta', `当前 ${formatBps(input.deltaBps)}，位于建议区间。`)

  if (input.dte < 14) add('DTE', 'WARN', '到期天数', 'DTE 低于 14，Gamma/指派风险需要额外复核。')
  else if (input.dte < settings.dteMin || input.dte > settings.dteMax) add('DTE', 'WARN', '到期天数', `当前 ${input.dte} 天，不在建议区间 ${settings.dteMin}–${settings.dteMax} 天。`)
  else add('DTE', 'PASS', '到期天数', `当前 ${input.dte} 天。`)

  if (input.ivBps === 0) add('IV', 'UNKNOWN', '隐含波动率', '未填写 IV。')
  else if (input.ivBps < settings.ivMinBps || input.ivBps > settings.ivMaxBps) add('IV', 'WARN', '隐含波动率', `当前 ${formatBps(input.ivBps)}，不在建议区间。`)
  else add('IV', 'PASS', '隐含波动率', `当前 ${formatBps(input.ivBps)}。`)
  if (input.ivPercentileBps === 0) add('IV_PERCENTILE', 'UNKNOWN', 'IV 分位', '未填写 IV 分位。')
  else if (input.ivPercentileBps < 5_000 || input.ivPercentileBps > 8_000) add('IV_PERCENTILE', 'WARN', 'IV 分位', 'IV 分位偏离策略偏好的中高区间。')
  else add('IV_PERCENTILE', 'PASS', 'IV 分位', 'IV 分位位于策略偏好区间。')

  addEventCheck(input.eventCheck, add)
  if (!input.marketDataAt) add('MARKET_DATA', 'UNKNOWN', '数据来源与时间', '未记录行情来源时间；记录仍可保存，但不能视为实时确认。')
  else if (Number.isNaN(new Date(input.marketDataAt).getTime())) add('MARKET_DATA', 'WARN', '数据来源与时间', '行情时间格式无法解析，请重新记录。')
  else if (now.getTime() - new Date(input.marketDataAt).getTime() > 24 * 60 * 60 * 1000) add('MARKET_DATA', 'WARN', '数据来源与时间', '行情时间已超过 24 小时。')
  else add('MARKET_DATA', 'PASS', '数据来源与时间', `行情时间 ${input.marketDataAt}。`)

  if (input.strategy === 'COVERED_CALL' && input.shareCostCents && input.strikePriceCents < input.shareCostCents) add('ASSIGNMENT_PROFIT', 'WARN', '被叫走结果', '行权价低于持仓成本，被叫走时可能实现亏损。')

  let calculation: WheelCalculation | null = null
  if (canCalculate(input)) {
    try {
      calculation = calculateWheelLeg(input, settings)
    } catch (error) {
      add('ARITHMETIC', 'BLOCK', '金额范围', error instanceof Error ? error.message : '金额组合超出安全整数范围。')
    }
  }
  const hasBlock = checks.some(({ severity }) => severity === 'BLOCK')
  const hasReview = checks.some(({ severity }) => severity === 'WARN' || severity === 'UNKNOWN')
  const status: WheelEvaluationStatus = hasBlock ? 'BLOCKED' : hasReview ? 'REVIEW' : 'READY'
  return Object.freeze({ status, ready: status !== 'BLOCKED', checks: Object.freeze(checks), calculation, ruleVersion: RULE_VERSION })
}

export function transitionWheelLeg(
  currentStatus: WheelLegStatus,
  event: WheelLegEvent,
  strategy: WheelStrategy,
): { readonly legStatus: WheelLegStatus; readonly cycleStatus: 'CASH' | 'SHARES_HELD' | 'CLOSED' } {
  if (currentStatus !== 'OPEN') throw new Error('当前状态不允许记录持仓事件。')
  const postExpiryCycleStatus = strategy === 'COVERED_CALL' ? 'SHARES_HELD' : 'CASH'
  if (event === 'CANCELLED') return Object.freeze({ legStatus: 'CANCELLED', cycleStatus: postExpiryCycleStatus })
  if (event === 'CLOSED') return Object.freeze({ legStatus: 'CLOSED', cycleStatus: postExpiryCycleStatus })
  if (event === 'EXPIRED') return Object.freeze({ legStatus: 'EXPIRED', cycleStatus: postExpiryCycleStatus })
  if (event === 'ASSIGNED' && strategy === 'CASH_SECURED_PUT') return Object.freeze({ legStatus: 'ASSIGNED', cycleStatus: 'SHARES_HELD' })
  if (event === 'CALLED_AWAY' && strategy === 'COVERED_CALL') return Object.freeze({ legStatus: 'CALLED_AWAY', cycleStatus: 'CASH' })
  throw new Error(`${event} 不适用于 ${strategy}。`)
}

function canCalculate(input: WheelLegInput): boolean {
  return Number.isSafeInteger(input.contracts) && input.contracts > 0
    && Number.isSafeInteger(input.optionPriceCents) && input.optionPriceCents >= 0
    && Number.isSafeInteger(input.feesCents) && input.feesCents >= 0
    && Number.isSafeInteger(input.strikePriceCents) && input.strikePriceCents > 0
    && (input.strategy === 'CASH_SECURED_PUT' || (Number.isSafeInteger(input.shareCostCents) && (input.shareCostCents ?? 0) > 0))
}

function annualizedBps(netCents: number, collateralCents: number, dte: number): number | null {
  if (!Number.isSafeInteger(dte) || dte <= 0 || collateralCents <= 0) return null
  const value = (BigInt(netCents) * 365n * 10_000n) / (BigInt(collateralCents) * BigInt(dte))
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null
}

function safePositiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${field} 必须是正的安全整数。`)
  return value
}

function safeNonNegativeInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${field} 必须是非负安全整数。`)
  return value
}

function safeMultiply(left: number, right: number, field: string): number {
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right) || !Number.isSafeInteger(left * right)) {
    throw new Error(`${field} 超出安全整数范围。`)
  }
  return left * right
}

function formatBps(value: number): string {
  return `${(value / 100).toFixed(2)}%`
}

function addEventCheck(
  event: WheelEventCheck,
  add: (code: string, severity: WheelCheckSeverity, label: string, detail: string) => void,
): void {
  if (event === 'CLEAR' || event === 'NOT_APPLICABLE') add('EVENTS', 'PASS', '事件检查', '未发现需要暂停开仓的事件。')
  else if (event === 'PENDING') add('EVENTS', 'UNKNOWN', '事件检查', '事件检查尚未完成。')
  else add('EVENTS', 'WARN', '事件检查', '存在财报、分红或其他事件，请在确认后再保存。')
}
