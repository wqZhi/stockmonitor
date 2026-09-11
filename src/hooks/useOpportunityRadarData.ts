import { useCallback, useEffect, useRef, useState } from 'react'

import {
  requestOpportunityDetail,
  requestOpportunityList,
  requestOpportunityStatus,
  submitOpportunityFeedback,
  type OpportunityDetailDto,
  type OpportunityFeedbackRating,
  type OpportunityListDto,
  type OpportunityListItemDto,
  type OpportunityStatusDto,
} from '../api/opportunity'

export interface OpportunityRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createOpportunityRequestFence(): OpportunityRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

export function newFeedbackRequestId(): string {
  return crypto.randomUUID()
}

export interface OpportunityRadarState {
  readonly status?: OpportunityStatusDto
  readonly items: readonly OpportunityListItemDto[]
  readonly closedItems: readonly OpportunityListItemDto[]
  readonly loading: boolean
  readonly error?: string
  readonly closedError?: string
  readonly historyLoading: boolean
  readonly stale: boolean
  readonly detail?: OpportunityDetailDto
  readonly detailLoading: boolean
  readonly detailError?: string
  readonly feedbackPending: boolean
  readonly feedbackStatus?: string
  readonly feedbackError?: string
}

const disabledState: OpportunityRadarState = {
  items: [], closedItems: [], loading: false, historyLoading: false, stale: false, detailLoading: false, feedbackPending: false,
}

export function useOpportunityRadarData(enabled: boolean) {
  const [state, setState] = useState<OpportunityRadarState>(() => ({ ...disabledState, loading: enabled }))
  const listFence = useRef<OpportunityRequestFence | undefined>(undefined)
  const detailFence = useRef<OpportunityRequestFence | undefined>(undefined)
  const feedbackFence = useRef<OpportunityRequestFence | undefined>(undefined)
  listFence.current ??= createOpportunityRequestFence()
  detailFence.current ??= createOpportunityRequestFence()
  feedbackFence.current ??= createOpportunityRequestFence()

  const refresh = useCallback(async () => {
    if (!enabled) return
    const fence = listFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, loading: true, historyLoading: true, error: undefined, closedError: undefined }))
    const [statusResult, listResult, closedResult] = await Promise.allSettled([
      requestOpportunityStatus(),
      requestOpportunityList({ lifecycle: 'ACTIVE', limit: 20 }),
      requestOpportunityList({ lifecycle: 'CLOSED', limit: 12 }),
    ])
    if (!fence.isCurrent(requestId)) return
    setState((current) => mergeOpportunityRefreshState(current, statusResult, listResult, closedResult))
  }, [enabled])

  const openDetail = useCallback(async (opportunityId: string) => {
    if (!enabled) return
    const fence = detailFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, detail: undefined, detailLoading: true, detailError: undefined, feedbackStatus: undefined, feedbackError: undefined }))
    try {
      const detail = await requestOpportunityDetail(opportunityId)
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, detail, detailLoading: false }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, detailLoading: false, detailError: errorMessage(error) }))
    }
  }, [enabled])

  const closeDetail = useCallback(() => {
    detailFence.current?.invalidate()
    feedbackFence.current?.invalidate()
    setState((current) => ({ ...current, detail: undefined, detailLoading: false, detailError: undefined, feedbackPending: false, feedbackStatus: undefined, feedbackError: undefined }))
  }, [])

  const submitFeedback = useCallback(async (opportunityId: string, rating: OpportunityFeedbackRating) => {
    if (!enabled) return
    const fence = feedbackFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, feedbackPending: true, feedbackStatus: undefined, feedbackError: undefined }))
    try {
      await submitOpportunityFeedback({ opportunityId, rating, requestId: newFeedbackRequestId() })
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, feedbackPending: false, feedbackStatus: '反馈已记录，仅用于 Shadow 人工评审。', feedbackError: undefined }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, feedbackPending: false, feedbackStatus: undefined, feedbackError: `反馈未记录：${errorMessage(error)}` }))
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      listFence.current?.invalidate()
      detailFence.current?.invalidate()
      feedbackFence.current?.invalidate()
      setState(disabledState)
      return
    }
    void refresh()
    return () => {
      listFence.current?.invalidate()
      detailFence.current?.invalidate()
      feedbackFence.current?.invalidate()
    }
  }, [enabled, refresh])

  return { ...state, refresh, openDetail, closeDetail, submitFeedback }
}

export function mergeOpportunityRefreshState(
  current: OpportunityRadarState,
  statusResult: PromiseSettledResult<OpportunityStatusDto>,
  listResult: PromiseSettledResult<OpportunityListDto>,
  closedResult?: PromiseSettledResult<OpportunityListDto>,
): OpportunityRadarState {
  const failures = [statusResult, listResult]
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => errorMessage(result.reason))
  const nextStatus = statusResult.status === 'fulfilled' ? statusResult.value : current.status
  const nextItems = listResult.status === 'fulfilled' ? listResult.value.items : current.items
  const nextClosedItems = closedResult?.status === 'fulfilled' ? closedResult.value.items : current.closedItems
  return {
    ...current,
    status: nextStatus,
    items: nextItems,
    closedItems: nextClosedItems,
    loading: false,
    historyLoading: false,
    closedError: closedResult?.status === 'rejected' ? errorMessage(closedResult.reason) : undefined,
    error: failures.length > 0 ? failures.join('；') : undefined,
    stale: failures.length > 0 && Boolean(nextStatus || nextItems.length > 0),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '机会雷达请求失败'
}
