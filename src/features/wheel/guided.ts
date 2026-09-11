import type { WheelLegInput, WheelStrategy } from '../../api/wheel.ts'
import type { WheelOptionCandidate } from '../../api/wheelMarket.ts'
import type { WheelEvaluation } from './domain.ts'

export type WheelExperienceMode = 'GUIDED' | 'QUICK'

export interface WheelExperienceState {
  readonly mode: WheelExperienceMode
  readonly selectedOptionSymbol?: string
}

export interface WheelGuidedStep {
  readonly id: 'CHOOSE_STRATEGY' | 'CHOOSE_SYMBOL' | 'CHOOSE_CONTRACT' | 'UNDERSTAND_TRADE' | 'SIMULATE' | 'REVIEW'
  readonly number: number
  readonly title: string
}

export type WheelGuidedStepId = WheelGuidedStep['id']

export const WHEEL_GUIDED_STEPS: readonly WheelGuidedStep[] = Object.freeze([
  Object.freeze({ id: 'CHOOSE_STRATEGY', number: 1, title: '选择策略' }),
  Object.freeze({ id: 'CHOOSE_SYMBOL', number: 2, title: '选择标的' }),
  Object.freeze({ id: 'CHOOSE_CONTRACT', number: 3, title: '选择合约' }),
  Object.freeze({ id: 'UNDERSTAND_TRADE', number: 4, title: '理解交易' }),
  Object.freeze({ id: 'SIMULATE', number: 5, title: '模拟开仓' }),
  Object.freeze({ id: 'REVIEW', number: 6, title: '确认并保存' }),
])

export interface WheelCandidateView {
  readonly visible: readonly WheelOptionCandidate[]
  readonly totalEligible: number
  readonly staleCount: number
  readonly countLabel: string
  readonly selectedOptionSymbol?: string
}

export type CandidateView = WheelCandidateView

export interface WheelLearningScenario {
  readonly title: string
  readonly detail: string
}

export interface WheelCapitalSummary {
  readonly requiredCents: number | null
  readonly buyingPowerCents: number | null
  readonly sufficient: boolean | null
  readonly label: string
}

export interface WheelLearningSummary {
  readonly capital: WheelCapitalSummary
  readonly scenarios: readonly [WheelLearningScenario, WheelLearningScenario, WheelLearningScenario]
  readonly disclaimer: string
}

export type LearningSummary = WheelLearningSummary

export function createWheelExperienceState(selectedOptionSymbol?: string): WheelExperienceState {
  return freezeState('GUIDED', selectedOptionSymbol)
}

export function setWheelExperienceMode(state: WheelExperienceState, mode: WheelExperienceMode): WheelExperienceState {
  return freezeState(mode, state.selectedOptionSymbol)
}

export function buildCandidateView(
  candidates: readonly WheelOptionCandidate[],
  strategy: WheelStrategy,
  selectedOptionSymbol?: string,
  now: Date = new Date(),
): WheelCandidateView {
  const expectedType = strategy === 'CASH_SECURED_PUT' ? 'put' : 'call'
  const matching = candidates.filter((candidate) => {
    const absoluteDelta = Math.abs(candidate.deltaBps)
    return candidate.strategy === strategy
      && candidate.type === expectedType
      && absoluteDelta >= 1_500
      && absoluteDelta <= 2_500
  })
  const eligible = matching.filter((candidate) => hasFreshQuote(candidate.quoteAt, now))
  const staleCount = matching.length - eligible.length
  const selected = selectedOptionSymbol
    ? eligible.find((candidate) => candidate.optionSymbol === selectedOptionSymbol)
    : undefined
  const firstPage = eligible.slice(0, 24)
  const visible = selected && !firstPage.includes(selected)
    ? [selected, ...firstPage.slice(0, 23)]
    : firstPage
  const optionName = expectedType === 'put' ? 'Put' : 'Call'
  const baseCountLabel = eligible.length > 24
    ? `${eligible.length} 个符合条件的 ${optionName} 候选，显示前 24 个`
    : eligible.length === 0
      ? `没有符合条件的 ${optionName} 候选`
      : `${eligible.length} 个符合条件的 ${optionName} 候选`
  const countLabel = staleCount > 0
    ? `${baseCountLabel}；另有 ${staleCount} 个候选行情已过期，请刷新`
    : baseCountLabel

  return Object.freeze({
    visible: Object.freeze(visible),
    totalEligible: eligible.length,
    staleCount,
    countLabel,
    ...(selected ? { selectedOptionSymbol: selected.optionSymbol } : {}),
  })
}

function hasFreshQuote(quoteAt: string, now: Date): boolean {
  const quoteTime = new Date(quoteAt).getTime()
  const nowTime = now.getTime()
  if (!Number.isFinite(quoteTime) || !Number.isFinite(nowTime)) return false
  const ageMs = nowTime - quoteTime
  return ageMs >= -5 * 60 * 1000 && ageMs <= 24 * 60 * 60 * 1000
}

export function buildWheelLearningSummary(
  input: WheelLegInput,
  evaluation: WheelEvaluation,
  buyingPowerCents?: number,
): WheelLearningSummary {
  const calculation = evaluation.calculation
  const knownBuyingPower = isKnownMoney(buyingPowerCents) ? buyingPowerCents : null
  const requiredCents = calculation?.collateralCents ?? null
  const sufficient = requiredCents === null || knownBuyingPower === null
    ? null
    : knownBuyingPower >= requiredCents
  const capital = Object.freeze({
    requiredCents,
    buyingPowerCents: knownBuyingPower,
    sufficient,
    label: capitalLabel(requiredCents, knownBuyingPower, sufficient),
  })
  const scenarios = input.strategy === 'COVERED_CALL'
    ? coveredCallScenarios(evaluation)
    : cashSecuredPutScenarios(evaluation)

  return Object.freeze({
    capital,
    scenarios,
    disclaimer: '这些情景用于本地模拟与学习，不构成投资建议，也不保证收益。',
  })
}

function freezeState(mode: WheelExperienceMode, selectedOptionSymbol?: string): WheelExperienceState {
  const selected = selectedOptionSymbol?.trim()
  return Object.freeze({ mode, ...(selected ? { selectedOptionSymbol: selected } : {}) })
}

function capitalLabel(requiredCents: number | null, buyingPowerCents: number | null, sufficient: boolean | null): string {
  if (requiredCents === null) return '资金占用：待完整输入后计算；账户购买力未知时不会假设可覆盖。'
  if (buyingPowerCents === null) return `预计资金占用 ${formatMoney(requiredCents)}；账户购买力未知。`
  return `预计资金占用 ${formatMoney(requiredCents)}；只读账户购买力 ${formatMoney(buyingPowerCents)}，${sufficient ? '当前模拟覆盖充足' : '当前模拟覆盖不足'}。`
}

function cashSecuredPutScenarios(evaluation: WheelEvaluation): readonly [WheelLearningScenario, WheelLearningScenario, WheelLearningScenario] {
  const calculation = evaluation.calculation
  return freezeScenarios([
    {
      title: '上涨或横盘',
      detail: calculation
        ? `期权可能到期失效；模拟净权利金为 ${formatMoney(calculation.netPremiumCents)}。`
        : '期权可能到期失效；净权利金需要完整价格后才能估算。',
    },
    {
      title: '跌破行权价',
      detail: calculation
        ? `可能被指派接入股票；估算盈亏平衡价为 ${formatMoney(calculation.breakevenPriceCents)}。`
        : '可能被指派接入股票；接货成本与盈亏平衡价尚待计算。',
    },
    {
      title: '提前管理',
      detail: calculation
        ? `可观察权利金是否回落至 ${formatMoney(calculation.profitTargetPriceCents)} 的 50% 止盈参考位。`
        : '可设置 50% 止盈或滚动计划；目标金额尚待计算。',
    },
  ])
}

function coveredCallScenarios(evaluation: WheelEvaluation): readonly [WheelLearningScenario, WheelLearningScenario, WheelLearningScenario] {
  const calculation = evaluation.calculation
  const calledAwayDetail = calculation?.maxProfitCents === null || !calculation
    ? '股票可能被叫走；最终损益需要完整持仓成本与价格后才能估算。'
    : `股票可能被叫走；行权时估算最大利润为 ${formatMoney(calculation.maxProfitCents)}。`
  return freezeScenarios([
    {
      title: '低于行权价',
      detail: calculation
        ? `股票通常继续持有；模拟净权利金为 ${formatMoney(calculation.netPremiumCents)}。`
        : '股票通常继续持有；净权利金需要完整价格后才能估算。',
    },
    { title: '高于行权价', detail: calledAwayDetail },
    {
      title: '提前管理',
      detail: calculation
        ? `可观察权利金是否回落至 ${formatMoney(calculation.profitTargetPriceCents)} 的 50% 止盈参考位。`
        : '可设置 50% 止盈或滚动计划；目标金额尚待计算。',
    },
  ])
}

function freezeScenarios(
  scenarios: [WheelLearningScenario, WheelLearningScenario, WheelLearningScenario],
): readonly [WheelLearningScenario, WheelLearningScenario, WheelLearningScenario] {
  return Object.freeze(scenarios.map((scenario) => Object.freeze(scenario))) as unknown as readonly [WheelLearningScenario, WheelLearningScenario, WheelLearningScenario]
}

function isKnownMoney(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
