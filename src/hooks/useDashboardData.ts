import { useCallback, useEffect, useRef, useState } from 'react'

import {
  DashboardRequestError,
  requestDashboard,
  type DashboardApiResponse,
  type DashboardProviderMeta,
} from '../api/dashboard'
import { readRefreshIntervalMs, type RefreshIntervalMs } from '../lib/preferences'

interface DashboardState {
  data?: DashboardApiResponse
  loading: boolean
  error?: string
  failedProviders?: readonly DashboardProviderMeta[]
  staleSince?: string
}

export interface LatestRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createLatestRequestFence(): LatestRequestFence {
  let generation = 0
  return {
    begin: () => {
      generation += 1
      return generation
    },
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => {
      generation += 1
    },
  }
}

export function useDashboardData(refreshIntervalMs: RefreshIntervalMs = readRefreshIntervalMs(), enabled = true) {
  const [state, setState] = useState<DashboardState>({ loading: enabled })
  const requestFence = useRef<LatestRequestFence | undefined>(undefined)
  requestFence.current ??= createLatestRequestFence()

  const refresh = useCallback(async () => {
    if (!enabled) {
      setState((current) => ({ ...current, loading: false }))
      return
    }
    const fence = requestFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, loading: true }))
    try {
      const payload = await requestDashboard()
      if (!fence.isCurrent(requestId)) return
      setState({ data: payload, loading: false })
    } catch (error) {
      if (!fence.isCurrent(requestId)) return
      setState((current) => ({
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : '无法读取真实行情',
        failedProviders: error instanceof DashboardRequestError ? error.providers : [],
        staleSince: current.data ? (current.staleSince ?? new Date().toISOString()) : undefined,
      }))
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      requestFence.current?.invalidate()
      setState((current) => ({ ...current, loading: false }))
      return
    }
    void refresh()
    const interval = window.setInterval(() => void refresh(), refreshIntervalMs)
    return () => {
      window.clearInterval(interval)
      requestFence.current?.invalidate()
    }
  }, [enabled, refresh, refreshIntervalMs])

  return { ...state, refresh }
}
