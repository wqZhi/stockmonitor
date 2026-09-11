import { useCallback, useEffect, useRef, useState } from 'react'

import {
  appendWheelLegObservation,
  createWheelLeg,
  createWheelPosition,
  recordWheelLegEvent,
  requestWheelLegObservations,
  requestWheelWorkspace,
  type CreateWheelLegRequest,
  type CreateWheelPositionRequest,
  type RecordWheelLegEventRequest,
  type RecordWheelLegObservationRequest,
  type WheelLegObservation,
  type WheelLeg,
  type WheelLegInput,
  type WheelWorkspaceData,
} from '../api/wheel'
import { evaluateWheelLeg } from '../features/wheel/domain'

export interface WheelRequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export interface WheelObservationSubmissionLock {
  tryBegin(legId: string): boolean
  finish(legId: string): void
}

export function createWheelObservationSubmissionLock(): WheelObservationSubmissionLock {
  const activeLegIds = new Set<string>()
  return {
    tryBegin: (legId) => {
      if (activeLegIds.has(legId)) return false
      activeLegIds.add(legId)
      return true
    },
    finish: (legId) => { activeLegIds.delete(legId) },
  }
}

export function createWheelRequestFence(): WheelRequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}

let fallbackRequestSequence = 0

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  fallbackRequestSequence = (fallbackRequestSequence + 1) % 0x100000
  const suffix = `${Date.now().toString(16)}${fallbackRequestSequence.toString(16)}`.slice(-12).padStart(12, '0')
  return `00000000-0000-4000-8000-${suffix}`
}

export function normalizeWheelView(data: WheelWorkspaceData | undefined): WheelWorkspaceData {
  return {
    cycles: data?.cycles ?? [],
    legs: data?.legs ?? [],
    settings: data?.settings ?? undefined,
  }
}

interface WheelState {
  readonly data: WheelWorkspaceData
  readonly loading: boolean
  readonly submitting: boolean
  readonly error?: string
  readonly status?: string
  readonly observationsByLegId: Readonly<Record<string, readonly WheelLegObservation[]>>
  readonly observationLoadingByLegId: Readonly<Record<string, boolean>>
  readonly observationSubmittingByLegId: Readonly<Record<string, boolean>>
  readonly observationErrorByLegId: Readonly<Record<string, string | undefined>>
}

export function useWheelData(symbol: string, enabled = true) {
  const [state, setState] = useState<WheelState>({
    data: normalizeWheelView(undefined), loading: false, submitting: false,
    observationsByLegId: {}, observationLoadingByLegId: {}, observationSubmittingByLegId: {}, observationErrorByLegId: {},
  })
  const requestFence = useRef<WheelRequestFence | undefined>(undefined)
  const mutationFence = useRef<WheelRequestFence | undefined>(undefined)
  const observationReadFences = useRef(new Map<string, WheelRequestFence>())
  const observationSubmissionLock = useRef<WheelObservationSubmissionLock | undefined>(undefined)
  requestFence.current ??= createWheelRequestFence()
  mutationFence.current ??= createWheelRequestFence()
  observationSubmissionLock.current ??= createWheelObservationSubmissionLock()

  const refresh = useCallback(async () => {
    if (!enabled) return
    const fence = requestFence.current
    if (!fence) return
    const requestId = fence.begin()
    setState((current) => ({ ...current, loading: true, error: undefined }))
    try {
      const data = await requestWheelWorkspace(symbol)
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, data: normalizeWheelView(data), loading: false, error: undefined }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, loading: false, error: error instanceof Error ? error.message : '无法读取 Wheel 记录' }))
    }
  }, [enabled, symbol])

  const mutate = useCallback(async <T,>(operation: () => Promise<T>, message: string): Promise<T | undefined> => {
    if (!enabled) return undefined
    requestFence.current?.invalidate()
    const fence = mutationFence.current
    if (!fence) return undefined
    const requestId = fence.begin()
    setState((current) => ({ ...current, submitting: true, error: undefined, status: undefined }))
    try {
      const result = await operation()
      if (fence.isCurrent(requestId)) {
        setState((current) => ({ ...current, submitting: false, status: message }))
        await refresh()
      }
      return result
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({ ...current, submitting: false, error: error instanceof Error ? error.message : '无法更新 Wheel 记录' }))
      throw error
    }
  }, [enabled, refresh])

  const createLeg = useCallback(async (input: WheelLegInput, cycleId?: string) => {
    const evaluation = evaluateWheelLeg(input)
    if (evaluation.status === 'BLOCKED') throw new Error('检查结果包含硬阻断条件，请先修正后再保存。')
    return mutate(async () => {
      const request: CreateWheelLegRequest = { requestId: createRequestId(), input }
      if (cycleId) return createWheelLeg(cycleId, request)
      const positionRequest: CreateWheelPositionRequest = {
        cycle: { requestId: createRequestId(), symbol: input.symbol, strategy: input.strategy },
        leg: request,
      }
      return (await createWheelPosition(positionRequest)).leg
    }, 'Wheel 开仓记录已保存（Paper Mode）。')
  }, [mutate])

  const recordEvent = useCallback(async (legId: string, request: Omit<RecordWheelLegEventRequest, 'requestId'>) => {
    return mutate<WheelLeg>(() => recordWheelLegEvent(legId, { ...request, requestId: createRequestId() }), '持仓事件已记录。')
  }, [mutate])

  const loadObservations = useCallback(async (legId: string) => {
    if (!enabled) return
    let fence = observationReadFences.current.get(legId)
    if (!fence) {
      fence = createWheelRequestFence()
      observationReadFences.current.set(legId, fence)
    }
    const requestId = fence.begin()
    setState((current) => ({
      ...current,
      observationLoadingByLegId: { ...current.observationLoadingByLegId, [legId]: true },
      observationErrorByLegId: { ...current.observationErrorByLegId, [legId]: undefined },
    }))
    try {
      const page = await requestWheelLegObservations(legId, 7)
      if (fence.isCurrent(requestId)) setState((current) => ({
        ...current,
        observationsByLegId: { ...current.observationsByLegId, [legId]: page.observations.slice(0, 7) },
        observationLoadingByLegId: { ...current.observationLoadingByLegId, [legId]: false },
      }))
    } catch (error) {
      if (fence.isCurrent(requestId)) setState((current) => ({
        ...current,
        observationLoadingByLegId: { ...current.observationLoadingByLegId, [legId]: false },
        observationErrorByLegId: { ...current.observationErrorByLegId, [legId]: error instanceof Error ? error.message : '无法读取观察记录' },
      }))
    }
  }, [enabled])

  const recordObservation = useCallback(async (legId: string, request: Omit<RecordWheelLegObservationRequest, 'requestId'>) => {
    const lock = observationSubmissionLock.current
    if (!enabled || !lock?.tryBegin(legId)) return undefined
    setState((current) => ({
      ...current,
      observationSubmittingByLegId: { ...current.observationSubmittingByLegId, [legId]: true },
      observationErrorByLegId: { ...current.observationErrorByLegId, [legId]: undefined },
    }))
    try {
      const observation = await appendWheelLegObservation(legId, { ...request, requestId: createRequestId() })
      setState((current) => ({
        ...current,
        observationSubmittingByLegId: { ...current.observationSubmittingByLegId, [legId]: false },
        status: '本地观察已记录。',
      }))
      await Promise.all([refresh(), loadObservations(legId)])
      return observation
    } catch (error) {
      setState((current) => ({
        ...current,
        observationSubmittingByLegId: { ...current.observationSubmittingByLegId, [legId]: false },
        observationErrorByLegId: { ...current.observationErrorByLegId, [legId]: error instanceof Error ? error.message : '无法保存观察记录' },
      }))
      throw error
    } finally {
      lock.finish(legId)
    }
  }, [enabled, loadObservations, refresh])

  useEffect(() => {
    if (!enabled) return
    for (const leg of state.data.legs) {
      if (leg.status === 'OPEN') void loadObservations(leg.id)
    }
  }, [enabled, loadObservations, state.data.legs])

  useEffect(() => {
    requestFence.current?.invalidate()
    mutationFence.current?.invalidate()
    setState((current) => ({ ...current, data: enabled ? current.data : normalizeWheelView(undefined), loading: enabled, submitting: false, error: undefined }))
    if (enabled) void refresh()
    return () => {
      requestFence.current?.invalidate()
      mutationFence.current?.invalidate()
      for (const fence of observationReadFences.current.values()) fence.invalidate()
    }
  }, [enabled, refresh])

  return { ...state, refresh, createLeg, recordEvent, loadObservations, recordObservation }
}
