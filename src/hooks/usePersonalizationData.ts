import { useCallback, useEffect, useRef, useState } from 'react'

import {
  requestPersonalization,
  saveAndGeneratePaperDecision,
  type GeneratePaperDecisionRequest,
  type PersonalizationData,
} from '../api/personalization'
import type { MarketSymbol } from '../types'

export interface PersonalizationRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createPersonalizationRequestFence(): PersonalizationRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

export interface SubmissionLock {
  acquire(): number | undefined
  release(token: number): void
  reset(): void
}

export function createSubmissionLock(): SubmissionLock {
  let generation = 0
  let lockedToken: number | undefined
  return {
    acquire: () => {
      if (lockedToken !== undefined) return undefined
      lockedToken = ++generation
      return lockedToken
    },
    release: (token) => {
      if (token === lockedToken) lockedToken = undefined
    },
    reset: () => {
      generation += 1
      lockedToken = undefined
    },
  }
}

interface PersonalizationState {
  readonly data?: PersonalizationData
  readonly loading: boolean
  readonly submitting: boolean
  readonly error?: string
  readonly status?: string
  readonly isHistorical: boolean
}

export function usePersonalizationData(symbol: MarketSymbol, enabled: boolean) {
  const [state, setState] = useState<PersonalizationState>({ loading: false, submitting: false, isHistorical: false })
  const refreshFence = useRef(createPersonalizationRequestFence())
  const submissionFence = useRef(createPersonalizationRequestFence())
  const submissionLock = useRef(createSubmissionLock())

  const refresh = useCallback(async () => {
    if (!enabled) return
    const requestId = refreshFence.current.begin()
    setState((current) => ({ ...current, loading: true, error: undefined }))
    try {
      const data = await requestPersonalization(symbol)
      if (refreshFence.current.isCurrent(requestId)) {
        setState((current) => ({ ...current, data, loading: false, error: undefined, isHistorical: false }))
      }
    } catch (error) {
      if (refreshFence.current.isCurrent(requestId)) {
        setState((current) => ({
          ...current, loading: false, error: error instanceof Error ? error.message : '无法读取个性化决策',
          isHistorical: Boolean(current.data?.decision ?? current.data?.latestDecision),
        }))
      }
    }
  }, [enabled, symbol])

  const submit = useCallback(async (request: GeneratePaperDecisionRequest) => {
    if (!enabled) return
    const lockToken = submissionLock.current.acquire()
    if (lockToken === undefined) return
    const requestId = submissionFence.current.begin()
    setState((current) => ({ ...current, submitting: true, error: undefined, status: undefined }))
    try {
      const data = await saveAndGeneratePaperDecision(request)
      if (submissionFence.current.isCurrent(requestId)) {
        setState((current) => ({ ...current, data, submitting: false, error: undefined, status: '纸面建议已保存到本机。', isHistorical: false }))
      }
      return data
    } catch (error) {
      if (submissionFence.current.isCurrent(requestId)) {
        setState((current) => ({ ...current, submitting: false, error: error instanceof Error ? error.message : '无法生成纸面建议', isHistorical: Boolean(current.data?.decision ?? current.data?.latestDecision) }))
      }
      throw error
    } finally {
      submissionLock.current.release(lockToken)
    }
  }, [enabled])

  useEffect(() => {
    refreshFence.current.invalidate()
    submissionFence.current.invalidate()
    submissionLock.current.reset()
    setState({ loading: enabled, submitting: false, isHistorical: false })
    if (enabled) void refresh()
    return () => {
      refreshFence.current.invalidate()
      submissionFence.current.invalidate()
    }
  }, [enabled, refresh, symbol])

  return { ...state, refresh, submit }
}
