import { useCallback, useEffect, useRef, useState } from 'react'

import { requestSingleStockResearch, type SingleStockResearch } from '../api/singleStockResearch'
import type { DashboardMode } from '../lib/preferences'
import type { MarketSymbol } from '../types'

export function shouldRequestSingleStockResearch(
  isSingleStock: boolean,
  mode: DashboardMode,
  featureEnabled = true,
) {
  return featureEnabled && isSingleStock && mode !== 'personalized'
}

export interface SingleStockResearchRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createSingleStockResearchRequestFence(): SingleStockResearchRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

export function retainSameSymbolHistoricalResearch(data: SingleStockResearch | undefined, symbol: MarketSymbol) {
  const sameSymbol = data?.symbol === symbol
  return { data: sameSymbol ? data : undefined, isHistorical: sameSymbol }
}

interface SingleStockResearchState {
  readonly data?: SingleStockResearch
  readonly loading: boolean
  readonly error?: string
  readonly isHistorical: boolean
}

export function useSingleStockResearch(symbol: MarketSymbol, enabled: boolean) {
  const [state, setState] = useState<SingleStockResearchState>({ loading: false, isHistorical: false })
  const requestFence = useRef(createSingleStockResearchRequestFence())

  const refresh = useCallback(async () => {
    if (!enabled) return
    const requestId = requestFence.current.begin()
    setState((current) => ({ ...current, loading: true, error: undefined }))
    try {
      const data = await requestSingleStockResearch(symbol)
      if (requestFence.current.isCurrent(requestId)) setState({ data, loading: false, isHistorical: false })
    } catch (error) {
      if (requestFence.current.isCurrent(requestId)) {
        setState((current) => ({
          ...retainSameSymbolHistoricalResearch(current.data, symbol),
          loading: false,
          error: error instanceof Error ? error.message : '无法读取单股前向研究',
        }))
      }
    }
  }, [enabled, symbol])

  useEffect(() => {
    requestFence.current.invalidate()
    setState({ loading: enabled, isHistorical: false })
    if (enabled) void refresh()
    return () => requestFence.current.invalidate()
  }, [enabled, refresh, symbol])

  return { ...state, refresh }
}
