import { useCallback, useEffect, useRef, useState } from 'react'

import { requestSingleStockAnalysis, type SingleStockAnalysis } from '../api/singleStockAnalysis'
import type { MarketSymbol } from '../types'
import type { DashboardMode } from '../lib/preferences'

export function shouldRequestSingleStockAnalysis(isSingleStock: boolean, mode: DashboardMode) {
  return isSingleStock && mode !== 'personalized'
}

export interface SingleStockAnalysisRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createSingleStockAnalysisRequestFence(): SingleStockAnalysisRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

export function retainSameSymbolHistoricalAnalysis(data: SingleStockAnalysis | undefined, symbol: MarketSymbol) {
  const sameSymbol = data?.symbol === symbol
  return { data: sameSymbol ? data : undefined, isHistorical: sameSymbol }
}

interface SingleStockAnalysisState {
  readonly data?: SingleStockAnalysis
  readonly loading: boolean
  readonly error?: string
  readonly isHistorical: boolean
}

export function useSingleStockAnalysis(symbol: MarketSymbol, enabled: boolean) {
  const [state, setState] = useState<SingleStockAnalysisState>({ loading: false, isHistorical: false })
  const requestFence = useRef(createSingleStockAnalysisRequestFence())

  const refresh = useCallback(async () => {
    if (!enabled) return
    const requestId = requestFence.current.begin()
    setState((current) => ({ ...current, loading: true, error: undefined }))
    try {
      const data = await requestSingleStockAnalysis(symbol)
      if (requestFence.current.isCurrent(requestId)) {
        setState({ data, loading: false, isHistorical: false })
      }
    } catch (error) {
      if (requestFence.current.isCurrent(requestId)) {
        setState((current) => ({
          ...retainSameSymbolHistoricalAnalysis(current.data, symbol),
          loading: false,
          error: error instanceof Error ? error.message : '无法读取单股部分观察',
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
