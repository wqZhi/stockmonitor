import { useCallback, useEffect, useState } from 'react'

import {
  appendRadarCommitmentEvent,
  createRadarCommitment,
  recordRadarCommitmentAdd,
  RadarRequestError,
  requestRadarCommitments,
  type AppendRadarEventRequest,
  type CreateRadarCommitmentRequest,
  type RadarCommitmentDto,
  type RecordRadarAddRequest,
} from '../api/radar'
import { createRequestFence } from '../lib/request-fence'

export interface RadarCommitmentsState {
  readonly commitments: readonly RadarCommitmentDto[]
  readonly researchBoundary?: string
  readonly loading: boolean
  readonly error?: string
  readonly submitting: boolean
  readonly submitError?: string
  readonly submitField?: string
  readonly submitStatus?: string
  readonly refresh: () => Promise<void>
  readonly create: (input: CreateRadarCommitmentRequest) => Promise<void>
  readonly appendEvent: (commitmentId: string, input: AppendRadarEventRequest) => Promise<void>
  readonly recordAdd: (commitmentId: string, input: RecordRadarAddRequest) => Promise<void>
}

export interface UseRadarCommitmentsOptions {
  readonly enabled?: boolean
  readonly fetcher?: typeof fetch
}

/**
 * Reads and writes the commitment ledger.
 *
 * A failed write keeps the last known list rather than clearing it: the ledger cannot be
 * edited, so the page showing an empty list after a rejected submit would suggest the
 * previous commitments had gone somewhere. Every write re-reads, because the derived
 * status and review timing come from the event trail rather than from the response alone.
 */
export function useRadarCommitments(options: UseRadarCommitmentsOptions = {}): RadarCommitmentsState {
  const enabled = options.enabled !== false
  const fetcher = options.fetcher
  const [fence] = useState(createRequestFence)
  const [commitments, setCommitments] = useState<readonly RadarCommitmentDto[]>([])
  const [researchBoundary, setResearchBoundary] = useState<string>()
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string>()
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string>()
  const [submitField, setSubmitField] = useState<string>()
  const [submitStatus, setSubmitStatus] = useState<string>()

  const refresh = useCallback(async () => {
    if (!enabled) return
    const requestId = fence.begin()
    setLoading(true)
    try {
      const data = await requestRadarCommitments({}, fetcher ?? fetch)
      if (!fence.isCurrent(requestId)) return
      setCommitments(data.commitments)
      setResearchBoundary(data.researchBoundary)
      setError(undefined)
    } catch (cause) {
      if (!fence.isCurrent(requestId)) return
      setError(cause instanceof Error ? cause.message : '读取承诺账本失败')
    } finally {
      if (fence.isCurrent(requestId)) setLoading(false)
    }
  }, [enabled, fence, fetcher])

  useEffect(() => { void refresh() }, [refresh])

  const runWrite = useCallback(async (operation: () => Promise<unknown>, successMessage: string) => {
    setSubmitting(true)
    setSubmitError(undefined)
    setSubmitField(undefined)
    setSubmitStatus(undefined)
    try {
      await operation()
      setSubmitStatus(successMessage)
      await refresh()
    } catch (cause) {
      // 保留现有列表：账本不可编辑，写入被拒时清空列表会让人以为原有承诺不见了
      setSubmitError(cause instanceof Error ? cause.message : '写入承诺账本失败')
      if (cause instanceof RadarRequestError) setSubmitField(cause.field)
    } finally {
      setSubmitting(false)
    }
  }, [refresh])

  const create = useCallback(async (input: CreateRadarCommitmentRequest) => {
    await runWrite(() => createRadarCommitment(input, fetcher ?? fetch), '承诺已写入并冻结')
  }, [fetcher, runWrite])

  const appendEvent = useCallback(async (commitmentId: string, input: AppendRadarEventRequest) => {
    await runWrite(
      () => appendRadarCommitmentEvent(commitmentId, input, fetcher ?? fetch),
      input.kind === 'CLOSED' ? '已记录平仓' : '已记录复核',
    )
  }, [fetcher, runWrite])

  const recordAdd = useCallback(async (commitmentId: string, input: RecordRadarAddRequest) => {
    await runWrite(() => recordRadarCommitmentAdd(commitmentId, input, fetcher ?? fetch), '已记录加仓')
  }, [fetcher, runWrite])

  return {
    commitments, researchBoundary, loading, error, submitting, recordAdd,
    submitError, submitField, submitStatus, refresh, create, appendEvent,
  }
}
