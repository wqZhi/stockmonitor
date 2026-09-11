export interface MarketBar {
  timestamp: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  vwap?: number
}

export type BarsBySymbol = Record<string, readonly MarketBar[]>

export interface ProviderStatus {
  id: 'alpaca' | 'massive' | 'fred' | 'cnn'
  label: string
  ok: boolean
  cadence: 'delayed-15m' | 'eod' | 'daily' | 'context'
  message: string
  updatedAt?: string
}

export interface ProviderResult<T> {
  data?: T
  status: ProviderStatus
}

export interface TickerMetadata {
  readonly symbol: string
  readonly displayName: string
  readonly type: string
  readonly market: string
  readonly locale: string
  readonly currency: string
  readonly active: boolean
  readonly primaryExchange?: string
  readonly sicCode?: string
  readonly sicDescription?: string
}
