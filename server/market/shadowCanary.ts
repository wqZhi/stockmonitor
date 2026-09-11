import type { CoreAssetId, Direction, SignalStage } from '../../src/types.ts'
import type { DataQualityStatus } from './dataQuality.ts'
import { getNyseSessionWindow, getNyseTradingDay } from './nyse-calendar.ts'

export interface ShadowCanaryRow {
  readonly evaluatedAt: string
  readonly inputWatermark: string
  readonly asset: string
  readonly legacyDirection: Direction
  readonly legacyStage: SignalStage
  readonly candidateDirection: Direction
  readonly candidateStage: SignalStage
  readonly evaluationStatus: 'COMPUTED' | 'ERROR'
  readonly dataQualityStatus: DataQualityStatus
  readonly confirmationAllowed: boolean
}

export interface ShadowCanaryMetrics {
  readonly totalRows: number
  readonly regularSessionRows: number
  readonly evaluationCycles: number
  readonly completeEvaluationCycles: number
  readonly assetCoverage: number
  readonly unexpectedAssetCount: number
  readonly computedCount: number
  readonly errorCount: number
  readonly errorRate: number
  readonly directionDifferenceRate: number
  readonly stageDifferenceRate: number
  readonly qualityGatedCount: number
  readonly qualityGatedRate: number
  readonly unsafeConfirmationCount: number
  readonly firstObservationAt?: string
  readonly lastObservationAt?: string
  readonly observedSpanMinutes: number
}

export interface ShadowCanaryReport {
  readonly date: string
  readonly status: 'MARKET_CLOSED' | 'CALENDAR_UNKNOWN' | 'INSUFFICIENT_DATA' | 'READY_FOR_REVIEW' | 'BLOCKED'
  readonly releaseRecommendation: 'HOLD' | 'REVIEW'
  readonly reasons: readonly string[]
  readonly evidenceLimitations: readonly string[]
  readonly metrics: ShadowCanaryMetrics
}

export type ShadowCanaryPriorStates = Readonly<Partial<Record<CoreAssetId, SignalStage>>>

const NEW_YORK_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
const CORE_ASSETS = ['SPY', 'QQQ', 'SMH'] as const
const CORE_ASSET_SET = new Set<string>(CORE_ASSETS)
const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function newYorkDate(value: string): string | undefined {
  const timestamp = new Date(value)
  return Number.isNaN(timestamp.getTime()) ? undefined : NEW_YORK_DATE.format(timestamp)
}

function newYorkMinute(value: string): number | undefined {
  const timestamp = new Date(value)
  if (Number.isNaN(timestamp.getTime())) return undefined
  const parts = Object.fromEntries(
    NEW_YORK_TIME.formatToParts(timestamp).map((part) => [part.type, part.value]),
  )
  const hour = Number(parts.hour)
  const minute = Number(parts.minute)
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : undefined
}

function safeRate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator
}

function hasCoreAsset(row: ShadowCanaryRow): row is ShadowCanaryRow & { readonly asset: CoreAssetId } {
  return CORE_ASSET_SET.has(row.asset)
}

export function analyzeShadowCanary(
  date: string,
  rows: readonly ShadowCanaryRow[],
  priorStates: ShadowCanaryPriorStates = {},
): ShadowCanaryReport {
  const tradingDay = getNyseTradingDay(date)
  const sessionWindow = getNyseSessionWindow(date)
  const dateRows = rows.filter((row) => newYorkDate(row.evaluatedAt) === date)
  const regularRows = dateRows.filter((row) => {
    const timestamp = Date.parse(row.evaluatedAt)
    return sessionWindow !== undefined
      && Number.isFinite(timestamp)
      && timestamp >= Date.parse(sessionWindow.openAt)
      && timestamp < Date.parse(sessionWindow.closeAt)
  })
  const evidenceRows = [...new Map(regularRows.map((row) => [
    `${row.inputWatermark}\u0000${row.asset}`,
    row,
  ])).values()]
  const coreRows = evidenceRows.filter(hasCoreAsset)
  const unexpectedAssetCount = evidenceRows.length - coreRows.length
  const computedRows = coreRows.filter((row) => row.evaluationStatus === 'COMPUTED')
  const errorCount = coreRows.length - computedRows.length
  const watermarks = coreRows
    .map((row) => row.inputWatermark)
    .filter((value, index, values) => values.indexOf(value) === index)
  const completeEvaluationCycles = watermarks.filter((inputWatermark) =>
    CORE_ASSETS.every((asset) => coreRows.some(
      (row) => row.inputWatermark === inputWatermark && row.asset === asset,
    )),
  )
  const assetCoverage = CORE_ASSETS.filter((asset) =>
    coreRows.some((row) => row.asset === asset),
  ).length
  const completeCycleTimes = completeEvaluationCycles
    .map((inputWatermark) => coreRows.find((row) => row.inputWatermark === inputWatermark)?.evaluatedAt)
    .filter((value): value is string => value !== undefined)
    .sort()
  const firstObservationAt = completeCycleTimes.at(0)
  const lastObservationAt = completeCycleTimes.at(-1)
  const observedSpanMinutes = firstObservationAt && lastObservationAt
    ? (Date.parse(lastObservationAt) - Date.parse(firstObservationAt)) / 60_000
    : 0
  const directionDifferences = computedRows.filter(
    (row) => row.candidateDirection !== row.legacyDirection,
  ).length
  const stageDifferences = computedRows.filter(
    (row) => row.candidateStage !== row.legacyStage,
  ).length
  const orderedComputedRows = [...computedRows].sort(
    (left, right) => left.evaluatedAt.localeCompare(right.evaluatedAt),
  )
  const unsafeConfirmationCount = orderedComputedRows.filter((row, index) => {
    if (row.confirmationAllowed || row.candidateStage !== 'CONFIRMED') return false
    const previousForAsset = orderedComputedRows
      .slice(0, index)
      .reverse()
      .find((candidate) => candidate.asset === row.asset)
    const previousStage = previousForAsset?.candidateStage ?? priorStates[row.asset]
    return previousStage !== 'CONFIRMED'
  }).length
  const qualityGatedCount = coreRows.filter((row) => !row.confirmationAllowed).length
  const metrics: ShadowCanaryMetrics = {
    totalRows: dateRows.length,
    regularSessionRows: coreRows.length,
    evaluationCycles: watermarks.length,
    completeEvaluationCycles: completeEvaluationCycles.length,
    assetCoverage,
    unexpectedAssetCount,
    computedCount: computedRows.length,
    errorCount,
    errorRate: safeRate(errorCount, coreRows.length),
    directionDifferenceRate: safeRate(directionDifferences, computedRows.length),
    stageDifferenceRate: safeRate(stageDifferences, computedRows.length),
    qualityGatedCount,
    qualityGatedRate: safeRate(qualityGatedCount, coreRows.length),
    unsafeConfirmationCount,
    firstObservationAt,
    lastObservationAt,
    observedSpanMinutes,
  }
  const evidenceLimitations = [
    'shadow-only Worker 已可独立运行；只有由 scheduler 完成并持有有效 lease fencing 的样本才计入验收，仍需覆盖至少一个完整交易日。',
    'NYSE 日历当前版本覆盖 2026–2028；覆盖范围外会保守阻断，特殊临时休市仍需年度 override。',
  ] as const

  if (tradingDay.status === 'UNKNOWN') {
    return {
      date,
      status: 'CALENDAR_UNKNOWN',
      releaseRecommendation: 'HOLD',
      reasons: [tradingDay.reason ?? '目标日期不在已验证的 NYSE 日历范围内。'],
      evidenceLimitations,
      metrics,
    }
  }

  if (tradingDay.status === 'CLOSED') {
    return {
      date,
      status: 'MARKET_CLOSED',
      releaseRecommendation: 'HOLD',
      reasons: [`NYSE 休市（${tradingDay.reason ?? tradingDay.sessionType}），样本不计入完整交易日验收。`],
      evidenceLimitations,
      metrics,
    }
  }

  const firstMinute = firstObservationAt ? newYorkMinute(firstObservationAt) : undefined
  const lastMinute = lastObservationAt ? newYorkMinute(lastObservationAt) : undefined
  const closeMinute = tradingDay.closeTimeEt === '13:00' ? 13 * 60 : 16 * 60
  const sessionMinutes = closeMinute - (9 * 60 + 30)
  // The actionable chart uses 5-minute bars. Scheduler heartbeats may run every
  // minute, but unchanged upstream watermarks are not independent evidence.
  const minimumCompleteCycles = Math.ceil((sessionMinutes / 5) * 0.9)
  const minimumSpanMinutes = sessionMinutes - 30
  const incompleteReasons = [
    ...(metrics.assetCoverage < 3 ? ['核心资产覆盖不足 3 个。'] : []),
    ...(metrics.unexpectedAssetCount > 0 ? ['检测到非核心资产记录，不能计入 M2 核心验收。'] : []),
    ...(metrics.completeEvaluationCycles < minimumCompleteCycles
      ? [`三只核心资产完整评估周期不足 ${minimumCompleteCycles} 个。`]
      : []),
    ...(firstMinute === undefined || firstMinute > 9 * 60 + 40 ? ['首个样本晚于 09:40 ET。'] : []),
    ...(lastMinute === undefined || lastMinute < closeMinute - 10
      ? [`末个样本早于 ${tradingDay.closeTimeEt === '13:00' ? '12:50' : '15:50'} ET。`]
      : []),
    ...(metrics.observedSpanMinutes < minimumSpanMinutes
      ? [`有效样本跨度不足 ${minimumSpanMinutes} 分钟。`]
      : []),
  ]
  if (incompleteReasons.length > 0) {
    return {
      date,
      status: 'INSUFFICIENT_DATA',
      releaseRecommendation: 'HOLD',
      reasons: incompleteReasons,
      evidenceLimitations,
      metrics,
    }
  }

  const blockedReasons = [
    ...(metrics.unsafeConfirmationCount > 0
      ? [`质量门关闭期间出现 ${metrics.unsafeConfirmationCount} 次新 CONFIRMED 状态。`]
      : []),
    ...(metrics.errorRate > 0.01 ? [`影子计算错误率 ${(metrics.errorRate * 100).toFixed(2)}% 超过 1% 阈值。`] : []),
    ...(metrics.qualityGatedRate > 0.2
      ? [`质量门控率 ${(metrics.qualityGatedRate * 100).toFixed(2)}% 超过 20% 阈值。`]
      : []),
    ...(metrics.directionDifferenceRate > 0.05
      ? [`方向差异率 ${(metrics.directionDifferenceRate * 100).toFixed(2)}% 超过 5% 阈值。`]
      : []),
    ...(metrics.stageDifferenceRate > 0.1
      ? [`阶段差异率 ${(metrics.stageDifferenceRate * 100).toFixed(2)}% 超过 10% 阈值。`]
      : []),
  ]
  if (blockedReasons.length > 0) {
    return {
      date,
      status: 'BLOCKED',
      releaseRecommendation: 'HOLD',
      reasons: blockedReasons,
      evidenceLimitations,
      metrics,
    }
  }

  return {
    date,
    status: 'READY_FOR_REVIEW',
    releaseRecommendation: 'REVIEW',
    reasons: ['完整性与初始安全阈值满足要求，仅可进入人工复核，不代表自动切流。'],
    evidenceLimitations,
    metrics,
  }
}
