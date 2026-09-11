import { useCallback, useEffect, useRef, useState } from 'react'

import type { WheelStrategy } from '../api/wheel'
import {
  requestWheelMarketAccount,
  requestWheelMarketOptions,
  requestWheelMarketStatus,
  type WheelMarketAccount,
  type WheelMarketOptions,
  type WheelMarketStatus,
} from '../api/wheelMarket'

export interface WheelMarketSnapshot {
  readonly status: WheelMarketStatus
  readonly account?: WheelMarketAccount
  readonly options?: WheelMarketOptions
}

export async function loadWheelMarketSnapshot(
  symbol: string,
  strategy: WheelStrategy,
  fetcher: typeof fetch = fetch,
): Promise<WheelMarketSnapshot> {
  const status = await requestWheelMarketStatus(fetcher)
  if (!status.configured) return Object.freeze({ status })
  const [account, options] = await Promise.all([
    requestWheelMarketAccount(fetcher),
    requestWheelMarketOptions(symbol, strategy, 30, 45, fetcher),
  ])
  return Object.freeze({ status, account, options })
}

interface WheelMarketState {
  readonly snapshot?: WheelMarketSnapshot
  readonly loading: boolean
  readonly error?: string
}

export function useWheelMarketData(symbol: string, strategy: WheelStrategy, enabled = true) {
  const [state, setState] = useState<WheelMarketState>({ loading: false })
  const generation = useRef(0)

  const refresh = useCallback(async () => {
    if (!enabled) return
    const requestId = ++generation.current
    // Clear the previous symbol/strategy snapshot while loading so stale contracts
    // can never be selected for the new request.
    setState({ loading: true })
    try {
      const snapshot = await loadWheelMarketSnapshot(symbol, strategy)
      if (requestId === generation.current) setState({ snapshot, loading: false })
    } catch (error) {
      if (requestId === generation.current) {
        setState({ loading: false, error: error instanceof Error ? error.message : '只读行情暂不可用' })
      }
    }
  }, [enabled, strategy, symbol])

  useEffect(() => {
    generation.current += 1
    if (!enabled) {
      setState({ loading: false })
      return
    }
    void refresh()
    return () => { generation.current += 1 }
  }, [enabled, refresh])

  return { ...state, refresh }
}
