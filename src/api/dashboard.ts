import type { AssetSnapshot, DetailRow, LeverageRiskCard, PulseMetric } from '../data/dashboard'
import type { QuickViewCopy } from '../data/quickDashboard'
import type { SignalLogEntry } from '../../server/db/signal-log'
import type { ShadowSignalDiagnostic } from '../../server/market/shadowSignal'
import type { ContributionComparison } from '../../server/market/contribution-comparison'
import type { MarketVerdict } from '../../server/market/market-verdict'
import type { CoreAssetId, SectorId } from '../types'

export interface ChartPoint {
  timestamp: string
  partial?: boolean
  open?: number
  high?: number
  low?: number
  close: number
  vwap?: number
  volatility?: number
}

export type ChartRange = '1D' | '5D' | '1M' | '3M' | '6M' | '1Y'
export type ChartRanges = Readonly<Record<ChartRange, readonly ChartPoint[]>>

export interface DashboardProviderMeta {
  id: 'alpaca' | 'massive' | 'fred' | 'cnn'
  label: string
  ok: boolean
  cadence: 'delayed-15m' | 'eod' | 'daily' | 'context'
  message: string
  updatedAt?: string
}

export interface DashboardMeta {
  status: 'live' | 'partial'
  generatedAt: string
  /** Sector counts a direction needs to reach WATCH / SETUP. Absent on older local servers. */
  stageThresholds?: { watchSectors: number; setupSectors: number }
  delayedByMinutes: number
  marketSession: '盘前' | '交易中' | '盘后' | '休市'
  providers: readonly DashboardProviderMeta[]
}

export interface DashboardApiResponse {
  success: true
  meta: DashboardMeta
  assets: readonly AssetSnapshot[]
  /** Aggregate of the market-wide sectors only. Absent on older local servers. */
  marketVerdict?: MarketVerdict
  pulseMetrics: readonly PulseMetric[]
  quickViews: Record<CoreAssetId, QuickViewCopy>
  detailsByAsset: Record<CoreAssetId, Record<SectorId, readonly DetailRow[]>>
  /** @deprecated Compatibility field for older local servers. */
  detailsBySector?: Record<SectorId, readonly DetailRow[]>
  charts: Record<CoreAssetId, ChartRanges>
  chartSignals: Record<CoreAssetId, readonly SignalLogEntry[]>
  contributionComparison: Record<CoreAssetId, ContributionComparison>
  signalLog: readonly SignalLogEntry[]
  leverageRisk: Record<CoreAssetId, readonly LeverageRiskCard[]>
  shadowDiagnostics?: Record<CoreAssetId, ShadowSignalDiagnostic>
}

export interface DashboardApiError {
  success: false
  error: string
  providers?: readonly DashboardProviderMeta[]
}

export class DashboardRequestError extends Error {
  readonly status?: number
  readonly providers: readonly DashboardProviderMeta[]

  constructor(message: string, options: { status?: number; providers?: readonly DashboardProviderMeta[] } = {}) {
    super(message)
    this.name = 'DashboardRequestError'
    this.status = options.status
    this.providers = options.providers ?? []
  }
}

export async function requestDashboard(fetcher: typeof fetch = fetch): Promise<DashboardApiResponse> {
  let response: Response
  try {
    response = await fetcher('/api/dashboard', { headers: { Accept: 'application/json' } })
  } catch (error) {
    throw new DashboardRequestError(error instanceof Error ? error.message : '无法连接本地行情服务')
  }

  let payload: DashboardApiResponse | DashboardApiError
  try {
    payload = await response.json() as DashboardApiResponse | DashboardApiError
  } catch {
    throw new DashboardRequestError(`行情服务返回无效数据（HTTP ${response.status}）`, { status: response.status })
  }

  if (!response.ok || !payload.success) {
    throw new DashboardRequestError(
      payload.success ? `行情服务响应异常（HTTP ${response.status}）` : payload.error,
      { status: response.status, providers: payload.success ? undefined : payload.providers },
    )
  }
  return payload
}
