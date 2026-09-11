import { useCallback, useEffect, useState } from 'react'

import {
  ignoreRadarSymbol, requestRadarCandidates, unignoreRadarSymbol, type RadarCandidateListDto,
} from '../api/radar'
import { createRequestFence } from '../lib/request-fence'

export interface RadarCandidatesState {
  readonly data?: RadarCandidateListDto
  readonly loading: boolean
  readonly error?: string
  readonly refresh: () => Promise<void>
  readonly ignore: (symbol: string) => Promise<void>
  readonly unignore: (symbol: string) => Promise<void>
}

/**
 * Reads today's candidate list.
 *
 * A failed refresh keeps the last list rather than clearing it, but the caller still sees
 * `error` — dropping to an empty list would read as "nothing qualified today", which is a
 * different claim from "the list could not be read".
 */
export function useRadarCandidates(options: { readonly enabled?: boolean; readonly fetcher?: typeof fetch } = {}): RadarCandidatesState {
  const enabled = options.enabled !== false
  const fetcher = options.fetcher
  const [fence] = useState(createRequestFence)
  const [data, setData] = useState<RadarCandidateListDto>()
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string>()

  const refresh = useCallback(async () => {
    if (!enabled) return
    const requestId = fence.begin()
    setLoading(true)
    try {
      const next = await requestRadarCandidates(fetcher ?? fetch)
      if (!fence.isCurrent(requestId)) return
      setData(next)
      setError(undefined)
    } catch (cause) {
      if (!fence.isCurrent(requestId)) return
      setError(cause instanceof Error ? cause.message : '读取候选名单失败')
    } finally {
      if (fence.isCurrent(requestId)) setLoading(false)
    }
  }, [enabled, fence, fetcher])

  useEffect(() => { void refresh() }, [refresh])

  // 忽略只改本读者的视图，不动排名也不动前向样本；失败时保持原状并抛给调用方
  const ignore = useCallback(async (symbol: string) => {
    const next = await ignoreRadarSymbol(symbol, fetcher ?? fetch)
    setData((current) => current ? { ...current, ignoredSymbols: next.ignoredSymbols } : current)
  }, [fetcher])

  const unignore = useCallback(async (symbol: string) => {
    const next = await unignoreRadarSymbol(symbol, fetcher ?? fetch)
    setData((current) => current ? { ...current, ignoredSymbols: next.ignoredSymbols } : current)
  }, [fetcher])

  return { data, loading, error, refresh, ignore, unignore }
}
