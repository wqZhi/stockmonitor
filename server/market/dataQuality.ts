import type { ProviderStatus } from '../providers/types.ts'

export type DataQualityStatus = 'GOOD' | 'DELAYED' | 'STALE' | 'PROXY' | 'MISSING' | 'CONFLICTED'
export type DataFrequency = 'REALTIME' | '5Min' | '1Day' | 'EOD' | 'EVENT'
export type DataProviderId = ProviderStatus['id'] | 'local' | 'computed'

export interface DataQualityInput {
  readonly key: string
  readonly provider: DataProviderId
  readonly timestamp?: string
  readonly isAvailable: boolean
  readonly frequency: DataFrequency
  readonly declaredDelaySeconds: number
  readonly maxAgeSeconds: number
  readonly isProxy: boolean
  readonly isCritical: boolean
  readonly isConflicted?: boolean
}

export interface DataQualityObservation extends DataQualityInput {
  readonly status: DataQualityStatus
  readonly ageSeconds?: number
  readonly isDelayed: boolean
  readonly reason: string
}

export interface AssetDataQualitySummary {
  readonly status: DataQualityStatus
  readonly allowsNewConfirmation: boolean
  readonly confidencePenalty: number
  readonly blockingKeys: readonly string[]
  readonly proxyKeys: readonly string[]
  readonly observations: readonly DataQualityObservation[]
}

const QUALITY_SEVERITY: Readonly<Record<DataQualityStatus, number>> = {
  GOOD: 0,
  DELAYED: 1,
  PROXY: 2,
  STALE: 3,
  CONFLICTED: 4,
  MISSING: 5,
}

const BLOCKING_STATUSES = new Set<DataQualityStatus>(['STALE', 'MISSING', 'CONFLICTED'])

export function assessDataPointQuality(input: DataQualityInput, now = new Date()): DataQualityObservation {
  const parsedTimestamp = input.timestamp ? Date.parse(input.timestamp) : Number.NaN
  const ageSeconds = (now.getTime() - parsedTimestamp) / 1_000

  if (!input.isAvailable || !input.timestamp || !Number.isFinite(parsedTimestamp) || ageSeconds < 0) {
    return { ...input, status: 'MISSING', isDelayed: input.declaredDelaySeconds > 0, reason: '时间戳缺失或无效' }
  }
  if (input.isConflicted) {
    return { ...input, status: 'CONFLICTED', ageSeconds, isDelayed: input.declaredDelaySeconds > 0, reason: '可信数据源之间存在冲突' }
  }
  if (ageSeconds > input.maxAgeSeconds) {
    return { ...input, status: 'STALE', ageSeconds, isDelayed: input.declaredDelaySeconds > 0, reason: `数据已超过允许时效 ${input.maxAgeSeconds} 秒` }
  }
  if (input.isProxy) {
    return { ...input, status: 'PROXY', ageSeconds, isDelayed: input.declaredDelaySeconds > 0, reason: '使用代理数据' }
  }
  if (input.declaredDelaySeconds > 0) {
    return { ...input, status: 'DELAYED', ageSeconds, isDelayed: true, reason: `供应商声明延迟 ${input.declaredDelaySeconds} 秒` }
  }
  return { ...input, status: 'GOOD', ageSeconds, isDelayed: false, reason: '数据及时且为直接数据' }
}

export function summarizeAssetDataQuality(
  inputObservations: readonly DataQualityObservation[],
): AssetDataQualitySummary {
  const observations = Object.freeze([...inputObservations])
  const effective = observations.filter((item) => item.isCritical || item.status !== 'MISSING')
  const status = effective.reduce<DataQualityStatus>(
    (worst, item) => QUALITY_SEVERITY[item.status] > QUALITY_SEVERITY[worst] ? item.status : worst,
    effective.length === 0 ? 'MISSING' : 'GOOD',
  )
  const blockingKeys = observations
    .filter((item) => item.isCritical && BLOCKING_STATUSES.has(item.status))
    .map((item) => item.key)
  const proxyKeys = observations.filter((item) => item.status === 'PROXY').map((item) => item.key)

  return Object.freeze({
    status,
    allowsNewConfirmation: blockingKeys.length === 0 && observations.some((item) => item.isCritical),
    confidencePenalty: confidencePenalty(status),
    blockingKeys: Object.freeze(blockingKeys),
    proxyKeys: Object.freeze(proxyKeys),
    observations,
  })
}

function confidencePenalty(status: DataQualityStatus): number {
  if (status === 'DELAYED') return 0.05
  if (status === 'PROXY') return 0.15
  if (status === 'GOOD') return 0
  return 1
}
