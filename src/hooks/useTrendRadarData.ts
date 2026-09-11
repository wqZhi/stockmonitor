import { useCallback, useEffect, useRef, useState } from 'react'

import {
  requestTrendDetail,
  requestTrendList,
  requestTrendStatus,
  type TrendDetailDto,
  type TrendListDto,
  type TrendListItemDto,
  type TrendStatusDto,
} from '../api/trend.ts'

export interface TrendRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createTrendRequestFence(): TrendRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

export interface TrendRadarState {
  readonly status?: TrendStatusDto
  readonly items: readonly TrendListItemDto[]
  readonly closedItems: readonly TrendListItemDto[]
  readonly loading: boolean
  readonly historyLoading: boolean
  readonly error?: string
  readonly closedError?: string
  readonly stale: boolean
  readonly detail?: TrendDetailDto
  readonly detailLoading: boolean
  readonly detailError?: string
}

const disabledState: TrendRadarState = {
  items: [], closedItems: [], loading: false, historyLoading: false, stale: false, detailLoading: false,
}

export function useTrendRadarData(enabled: boolean) {
  const [state, setState] = useState<TrendRadarState>(() => ({ ...disabledState, loading: enabled }))
  const listFence = useRef<TrendRequestFence | undefined>(undefined)
  const detailFence = useRef<TrendRequestFence | undefined>(undefined)
  listFence.current ??= createTrendRequestFence()
  detailFence.current ??= createTrendRequestFence()

  const refresh = useCallback(async () => {
    if (!enabled || !listFence.current) return
    const fence = listFence.current
    const requestId = fence.begin()
    setState((current) => ({ ...current, loading: true, historyLoading: true, error: undefined, closedError: undefined }))
    const [statusResult, activeResult, closedResult] = await Promise.allSettled([
      requestTrendStatus(),
      requestTrendList({ lifecycle: 'ACTIVE', limit: 20 }),
      requestTrendList({ lifecycle: 'CLOSED', limit: 20 }),
    ])
    if (!fence.isCurrent(requestId)) return
    setState((current) => mergeTrendRefreshState(current, statusResult, activeResult, closedResult))
  }, [enabled])

  const openDetail = useCallback(async (id: string) => {
    if (!enabled || !detailFence.current) return
    const fence = detailFence.current
    const requestId = fence.begin()
    setState((current) => ({ ...current, detail: undefined, detailLoading: true, detailError: undefined }))
    try {
      const detail = await requestTrendDetail(id)
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, detail, detailLoading: false }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, detailLoading: false, detailError: errorMessage(error) }))
    }
  }, [enabled])

  const closeDetail = useCallback(() => {
    detailFence.current?.invalidate()
    setState((current) => ({ ...current, detail: undefined, detailLoading: false, detailError: undefined }))
  }, [])

  useEffect(() => {
    if (!enabled) {
      listFence.current?.invalidate()
      detailFence.current?.invalidate()
      setState(disabledState)
      return
    }
    void refresh()
    return () => { listFence.current?.invalidate(); detailFence.current?.invalidate() }
  }, [enabled, refresh])

  return { ...state, refresh, openDetail, closeDetail }
}

export function mergeTrendRefreshState(
  current: TrendRadarState,
  statusResult: PromiseSettledResult<TrendStatusDto>,
  activeResult: PromiseSettledResult<TrendListDto>,
  closedResult: PromiseSettledResult<TrendListDto>,
): TrendRadarState {
  const failures = [statusResult, activeResult]
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => errorMessage(result.reason))
  const status = statusResult.status === 'fulfilled' ? statusResult.value : current.status
  const items = activeResult.status === 'fulfilled' ? activeResult.value.items : current.items
  const closedItems = closedResult.status === 'fulfilled' ? closedResult.value.items : current.closedItems
  return {
    ...current,
    status,
    items,
    closedItems,
    loading: false,
    historyLoading: false,
    error: failures.length > 0 ? failures.join('；') : undefined,
    closedError: closedResult.status === 'rejected' ? errorMessage(closedResult.reason) : undefined,
    stale: failures.length > 0 && Boolean(status || items.length > 0),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '趋势机会请求失败'
}
