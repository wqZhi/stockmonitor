import { useCallback, useEffect, useState } from 'react'

import {
  ignoreRadarSymbol, requestRadarCandidateDetail, requestRadarCandidates, unignoreRadarSymbol,
  type RadarCandidateDetailDto, type RadarCandidateListDto,
} from '../api/radar'
import { createRequestFence } from '../lib/request-fence'

export interface RadarCandidatesState {
  readonly data?: RadarCandidateListDto
  readonly loading: boolean
  readonly error?: string
  readonly refresh: () => Promise<void>
  readonly ignore: (symbol: string) => Promise<void>
  readonly unignore: (symbol: string) => Promise<void>
  readonly selectedSymbol?: string
  readonly detail?: RadarCandidateDetailDto
  readonly detailLoading: boolean
  readonly detailError?: string
  readonly select: (symbol: string) => Promise<void>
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
  const [detailFence] = useState(createRequestFence)
  const [selectedSymbol, setSelectedSymbol] = useState<string>()
  const [detail, setDetail] = useState<RadarCandidateDetailDto>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string>()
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

  const select = useCallback(async (symbol: string) => {
    const requestId = detailFence.begin()
    setSelectedSymbol(symbol)
    setDetailLoading(true)
    setDetailError(undefined)
    try {
      const next = await requestRadarCandidateDetail(symbol, fetcher ?? fetch)
      if (!detailFence.isCurrent(requestId)) return
      setDetail(next)
    } catch (cause) {
      if (!detailFence.isCurrent(requestId)) return
      // 保留上一条详情并报错：清空会让人以为这只标的没有详情
      setDetailError(cause instanceof Error ? cause.message : '读取候选详情失败')
    } finally {
      if (detailFence.isCurrent(requestId)) setDetailLoading(false)
    }
  }, [detailFence, fetcher])

  // 名单读回来后自动选中第一条：空着的详情栏占掉近半屏宽度而不提供任何信息。
  // 只在用户还没选过时自动选，否则会把用户的选择覆盖掉。
  const firstSymbol = data?.snapshot?.candidates[0]?.symbol
  useEffect(() => {
    if (!firstSymbol || selectedSymbol !== undefined) return
    void select(firstSymbol)
  }, [firstSymbol, selectedSymbol, select])

  return {
    data, loading, error, refresh, ignore, unignore,
    selectedSymbol, detail, detailLoading, detailError, select,
  }
}
