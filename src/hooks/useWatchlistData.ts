import { useCallback, useEffect, useRef, useState } from 'react'

import {
  addWatchlistItem,
  deleteWatchlistItem,
  reorderWatchlist,
  requestWatchlist,
  validateWatchlistSymbol,
  type SymbolValidationResult,
  type WatchlistData,
  type WatchlistItem,
} from '../api/watchlist'
import { normalizeMarketSymbol, type MarketSymbol } from '../types'

export interface WatchlistRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createWatchlistRequestFence(): WatchlistRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

export function moveWatchlistSymbol(items: readonly WatchlistItem[], symbol: string, direction: 'up' | 'down'): readonly WatchlistItem[] {
  const index = items.findIndex((item) => item.symbol === symbol)
  if (index < 0 || items[index]?.isCoreAsset) return items
  const targetIndex = index + (direction === 'up' ? -1 : 1)
  if (targetIndex < 0 || targetIndex >= items.length || items[targetIndex]?.isCoreAsset) return items
  const reordered = [...items]
  const current = reordered[index]
  const target = reordered[targetIndex]
  if (!current || !target) return items
  reordered[index] = { ...target, sortOrder: index }
  reordered[targetIndex] = { ...current, sortOrder: targetIndex }
  return reordered
}

interface WatchlistState {
  readonly data?: WatchlistData
  readonly loading: boolean
  readonly mutationLoading: boolean
  readonly validationLoading: boolean
  readonly validation?: SymbolValidationResult
  readonly listError?: string
  readonly formError?: string
  readonly status?: string
}

export function useWatchlistData(enabled = true) {
  const [state, setState] = useState<WatchlistState>({ loading: enabled, mutationLoading: false, validationLoading: false })
  const requestFence = useRef<WatchlistRequestFence | undefined>(undefined)
  const validationFence = useRef<WatchlistRequestFence | undefined>(undefined)
  const mutationFence = useRef<WatchlistRequestFence | undefined>(undefined)
  requestFence.current ??= createWatchlistRequestFence()
  validationFence.current ??= createWatchlistRequestFence()
  mutationFence.current ??= createWatchlistRequestFence()

  const refresh = useCallback(async () => {
    if (!enabled) {
      setState((current) => ({ ...current, loading: false }))
      return
    }
    const fence = requestFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, loading: true, listError: undefined }))
    try {
      const data = await requestWatchlist()
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, data, loading: false, listError: undefined }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, loading: false, listError: error instanceof Error ? error.message : '无法读取 ETF 自选' }))
    }
  }, [enabled])

  const validate = useCallback(async (value: string) => {
    const fence = validationFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, validationLoading: true, validation: undefined, formError: undefined, status: undefined }))
    try {
      const validation = await validateWatchlistSymbol(value)
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, validation, validationLoading: false, status: `${validation.profile.symbol} 已确认是 ETF，可以添加。` }))
      return validation
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, validationLoading: false, formError: error instanceof Error ? error.message : '无法验证代码' }))
      throw error
    }
  }, [])

  const mutate = useCallback(async (operation: () => Promise<unknown>, message: string) => {
    if (!enabled) return
    requestFence.current?.invalidate()
    const fence = mutationFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, mutationLoading: true, formError: undefined, status: undefined }))
    try {
      await operation()
      const data = await requestWatchlist()
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, data, loading: false, mutationLoading: false, validation: undefined, status: message }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, mutationLoading: false, formError: error instanceof Error ? error.message : '无法更新 ETF 自选' }))
      throw error
    }
  }, [enabled])

  const add = useCallback(async (value: string) => {
    const symbol = normalizeMarketSymbol(value)
    await mutate(() => addWatchlistItem(symbol), `${symbol} 已加入自选。`)
  }, [mutate])

  const remove = useCallback(async (value: string) => {
    const symbol = normalizeMarketSymbol(value)
    await mutate(() => deleteWatchlistItem(symbol), `${symbol} 已从自选移除。`)
  }, [mutate])

  const move = useCallback(async (symbol: MarketSymbol, direction: 'up' | 'down') => {
    const items = state.data?.items ?? []
    const reordered = moveWatchlistSymbol(items, symbol, direction)
    if (reordered === items) return
    await mutate(() => reorderWatchlist(reordered.map((item) => item.symbol)), `${symbol} 的顺序已更新。`)
  }, [mutate, state.data?.items])

  useEffect(() => {
    if (!enabled) {
      requestFence.current?.invalidate()
      validationFence.current?.invalidate()
      mutationFence.current?.invalidate()
      setState((current) => ({ ...current, loading: false, mutationLoading: false, validationLoading: false }))
      return
    }
    void refresh()
    return () => {
      requestFence.current?.invalidate()
      validationFence.current?.invalidate()
      mutationFence.current?.invalidate()
    }
  }, [enabled, refresh])

  return { ...state, refresh, validate, add, remove, move }
}
