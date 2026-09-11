import { createHash, randomUUID } from 'node:crypto'

import { normalizeMarketSymbol } from '../../src/types.ts'
import {
  DEFAULT_WHEEL_RULE_SETTINGS,
  evaluateWheelLeg,
  transitionWheelLeg,
  type WheelEvaluation,
  type WheelRuleSettings,
} from '../../src/features/wheel/domain.ts'
import type {
  CreateWheelCycleRequest,
  CreateWheelLegRequest,
  RecordWheelLegEventRequest,
  SaveWheelSettingsRequest,
  WheelCycle,
  WheelLeg,
  WheelWorkspaceData,
  WheelSettings,
  WheelLegStatus,
  WheelPosition,
} from '../../src/api/wheel.ts'
import {
  WheelObservationRepositoryError,
  WheelEventRepositoryError,
  type AppendWheelLegObservation,
  type SqliteWheelRepository,
  type StoredWheelLegObservation,
} from '../db/wheel-repository.ts'
import { calculateWheelMonitoring } from '../../src/features/wheel/monitoring.ts'

export type WheelServiceErrorCode =
  | 'INVALID_SYMBOL' | 'INVALID_INPUT' | 'CYCLE_NOT_FOUND' | 'LEG_NOT_FOUND'
  | 'LEG_NOT_OBSERVABLE' | 'CONFLICTING_REQUEST' | 'CHECK_BLOCKED' | 'INVALID_EVENT'

export class WheelServiceError extends Error {
  constructor(readonly code: WheelServiceErrorCode, message: string, readonly field?: string) {
    super(message)
    this.name = 'WheelServiceError'
  }
}

export interface WheelApiService {
  getWorkspace(symbol: string, limit: number): WheelWorkspaceData
  saveSettings(request: SaveWheelSettingsRequest): WheelSettings
  createCycle(request: CreateWheelCycleRequest): WheelCycle
  createLeg(cycleId: string, request: CreateWheelLegRequest): WheelLeg
  createCycleAndLeg?(cycleRequest: CreateWheelCycleRequest, legRequest: CreateWheelLegRequest): WheelPosition
  recordEvent(legId: string, request: RecordWheelLegEventRequest): WheelLeg
  recordObservation(legId: string, request: AppendWheelLegObservation): Readonly<{ created: boolean; observation: StoredWheelLegObservation }>
  getObservations(legId: string, limit: number): readonly StoredWheelLegObservation[]
}

export class WheelService implements WheelApiService {
  constructor(private readonly repository: SqliteWheelRepository, private readonly now: () => Date = () => new Date()) {}

  getWorkspace(symbol: string, limit: number): WheelWorkspaceData {
    return this.repository.listWorkspace(this.symbol(symbol), Math.min(100, Math.max(1, Math.trunc(limit))))
  }

  saveSettings(request: SaveWheelSettingsRequest): WheelSettings {
    const current = this.repository.getSettings()
    const dteMin = request.dteMin ?? current.dteMin ?? 30
    const dteMax = request.dteMax ?? current.dteMax ?? 45
    const deltaMinBps = request.deltaMinBps ?? current.deltaMinBps ?? 1_500
    const deltaMaxBps = request.deltaMaxBps ?? current.deltaMaxBps ?? 2_500
    const ivMinBps = request.ivMinBps ?? current.ivMinBps ?? 2_000
    const ivMaxBps = request.ivMaxBps ?? current.ivMaxBps ?? 3_500
    const profitTargetBps = request.profitTargetBps ?? current.profitTargetBps ?? 5_000
    const values = [dteMin, dteMax, deltaMinBps, deltaMaxBps, ivMinBps, ivMaxBps, profitTargetBps]
    if (values.some((value) => !Number.isSafeInteger(value))
      || dteMin < 1 || dteMax > 365 || deltaMinBps < 1 || deltaMaxBps > 10_000
      || ivMinBps < 0 || ivMaxBps > 10_000 || profitTargetBps < 0 || profitTargetBps > 10_000
      || dteMin > dteMax || deltaMinBps > deltaMaxBps || ivMinBps > ivMaxBps) {
      throw new WheelServiceError('INVALID_INPUT', 'Wheel 设置的最小值不能大于最大值', 'settings')
    }
    return this.repository.saveSettings(request, this.now().toISOString())
  }

  createCycle(request: CreateWheelCycleRequest): WheelCycle {
    const symbol = this.symbol(request.symbol)
    const cycleRequest = Object.freeze({ ...request, requestId: request.requestId.toLowerCase(), symbol })
    const existing = this.repository.findCycleByRequestId(cycleRequest.requestId)
    if (existing) {
      if (existing.symbol !== symbol || existing.strategy !== cycleRequest.strategy || existing.notes !== cycleRequest.notes) {
        throw new WheelServiceError('CONFLICTING_REQUEST', 'requestId 已用于不同的 Wheel 周期', 'requestId')
      }
      return existing
    }
    return this.repository.createCycle(cycleRequest, randomUUID(), this.now().toISOString())
  }

  createLeg(cycleId: string, request: CreateWheelLegRequest): WheelLeg {
    const cycle = this.repository.findCycle(cycleId)
    if (!cycle) throw new WheelServiceError('CYCLE_NOT_FOUND', 'Wheel 周期不存在', 'cycleId')
    const input = deriveCoveredCallInput(this.repository, cycleId, normalizeInput(request.input))
    const legRequest = Object.freeze({ ...request, requestId: request.requestId.toLowerCase() })
    const existing = this.repository.findLegByRequestId(legRequest.requestId)
    if (existing) {
      if (existing.cycleId !== cycleId || canonicalJson(existing.input) !== canonicalJson(input)) {
        throw new WheelServiceError('CONFLICTING_REQUEST', 'requestId 已用于不同的 Wheel 开仓记录', 'requestId')
      }
      return existing
    }
    if (input.symbol !== cycle.symbol) throw new WheelServiceError('INVALID_INPUT', '期权输入必须与 Wheel 周期的标的一致', 'input')
    if (cycle.status === 'PUT_OPEN' || cycle.status === 'CALL_OPEN' || cycle.status === 'CLOSED') {
      throw new WheelServiceError('INVALID_INPUT', '当前 Wheel 周期仍有未完成腿，或已经结束；请先记录事件或新建周期', 'cycleId')
    }
    if (cycle.status === 'CASH' && input.strategy !== 'CASH_SECURED_PUT') {
      throw new WheelServiceError('INVALID_INPUT', '现金阶段只能新建 Cash-Secured Put', 'input.strategy')
    }
    if (cycle.status === 'SHARES_HELD' && input.strategy !== 'COVERED_CALL') {
      throw new WheelServiceError('INVALID_INPUT', '持股阶段只能新建 Covered Call', 'input.strategy')
    }
    const settings = toRuleSettings(this.repository.getSettings())
    const evaluation = evaluateWheelLeg(input, this.now(), settings)
    if (evaluation.status === 'BLOCKED') {
      throw new WheelServiceError('CHECK_BLOCKED', '检查结果包含硬阻断条件，请先修正后再保存', 'input')
    }
    const snapshotSha256 = createHash('sha256').update(canonicalJson({ input, evaluation })).digest('hex')
    const leg = this.repository.createLeg(input, cycleId, legRequest.requestId, randomUUID(), this.now().toISOString(),
      evaluationSnapshot(evaluation), evaluation.calculation?.profitTargetPriceCents ?? null, evaluation.ruleVersion, snapshotSha256)
    return leg
  }

  createCycleAndLeg(cycleRequest: CreateWheelCycleRequest, legRequest: CreateWheelLegRequest): WheelPosition {
    const symbol = this.symbol(cycleRequest.symbol)
    const input = normalizeInput(legRequest.input)
    const normalizedCycle = Object.freeze({ ...cycleRequest, requestId: cycleRequest.requestId.toLowerCase(), symbol })
    const normalizedLeg = Object.freeze({ ...legRequest, requestId: legRequest.requestId.toLowerCase(), input })
    const existingLeg = this.repository.findLegByRequestId(normalizedLeg.requestId)
    if (existingLeg) {
      const existingCycle = this.repository.findCycle(existingLeg.cycleId)
      if (!existingCycle || existingCycle.requestId !== normalizedCycle.requestId
        || existingCycle.symbol !== symbol || existingCycle.strategy !== normalizedCycle.strategy
        || existingCycle.notes !== normalizedCycle.notes
        || canonicalJson(existingLeg.input) !== canonicalJson(input)) {
        throw new WheelServiceError('CONFLICTING_REQUEST', 'requestId 已用于不同的 Wheel 开仓记录', 'requestId')
      }
      return Object.freeze({ cycle: existingCycle, leg: existingLeg })
    }

    const existingCycle = this.repository.findCycleByRequestId(normalizedCycle.requestId)
    if (existingCycle) {
      if (existingCycle.symbol !== symbol || existingCycle.strategy !== normalizedCycle.strategy
        || existingCycle.notes !== normalizedCycle.notes) {
        throw new WheelServiceError('CONFLICTING_REQUEST', 'requestId 已用于不同的 Wheel 周期', 'requestId')
      }
      return Object.freeze({ cycle: existingCycle, leg: this.createLeg(existingCycle.id, normalizedLeg) })
    }
    if (input.symbol !== symbol) {
      throw new WheelServiceError('INVALID_INPUT', '期权输入必须与 Wheel 周期的标的一致', 'input.symbol')
    }
    if (normalizedCycle.strategy !== input.strategy) {
      throw new WheelServiceError('INVALID_INPUT', '新建 Wheel 周期的策略必须与第一条腿一致', 'strategy')
    }

    const cycle = Object.freeze({ ...normalizedCycle })
    const settings = toRuleSettings(this.repository.getSettings())
    const now = this.now()
    const evaluation = evaluateWheelLeg(input, now, settings)
    if (evaluation.status === 'BLOCKED') {
      throw new WheelServiceError('CHECK_BLOCKED', '检查结果包含硬阻断条件，请先修正后再保存', 'input')
    }
    const snapshotSha256 = createHash('sha256').update(canonicalJson({ input, evaluation })).digest('hex')
    const position = this.repository.createCycleAndLeg(
      cycle,
      input,
      normalizedLeg.requestId,
      randomUUID(),
      randomUUID(),
      now.toISOString(),
      evaluationSnapshot(evaluation),
      evaluation.calculation?.profitTargetPriceCents ?? null,
      evaluation.ruleVersion,
      snapshotSha256,
    )
    return Object.freeze({ cycle: position.cycle, leg: position.leg })
  }

  recordEvent(legId: string, request: RecordWheelLegEventRequest): WheelLeg {
    const leg = this.repository.findLeg(legId)
    if (!leg) throw new WheelServiceError('LEG_NOT_FOUND', 'Wheel 持仓不存在', 'legId')
    const settlesAtZero = request.event === 'EXPIRED' || request.event === 'ASSIGNED' || request.event === 'CALLED_AWAY'
    const normalizedRequest = Object.freeze({
      ...request,
      ...(settlesAtZero && request.optionPriceCents === undefined ? { optionPriceCents: 0 } : {}),
      requestId: request.requestId.toLowerCase(),
    })
    const existingEvent = this.repository.findEventByRequestId(normalizedRequest.requestId)
    if (existingEvent && (existingEvent.legId !== legId || existingEvent.event !== normalizedRequest.event
      || canonicalJson(existingEvent.payload) !== canonicalJson(normalizedRequest))) {
      throw new WheelServiceError('CONFLICTING_REQUEST', 'requestId 已用于不同的 Wheel 事件', 'requestId')
    }
    if (existingEvent) return leg
    let result: ReturnType<typeof transitionWheelLeg>
    try {
      result = transitionWheelLeg(leg.status as WheelLegStatus, normalizedRequest.event, leg.strategy as 'CASH_SECURED_PUT' | 'COVERED_CALL')
    } catch (error) {
      throw new WheelServiceError('INVALID_EVENT', error instanceof Error ? error.message : '持仓事件不适用', 'event')
    }
    try {
      return this.repository.recordEvent(leg, normalizedRequest, result, this.now().toISOString())
    } catch (error) {
      if (error instanceof WheelEventRepositoryError) {
        throw new WheelServiceError('INVALID_EVENT', 'Wheel 持仓已不再是 OPEN，终态事件未写入', 'event')
      }
      throw error
    }
  }

  recordObservation(
    legId: string,
    request: AppendWheelLegObservation,
  ): Readonly<{ created: boolean; observation: StoredWheelLegObservation }> {
    const leg = this.repository.findLeg(legId)
    if (!leg) throw new WheelServiceError('LEG_NOT_FOUND', 'Wheel 持仓不存在', 'legId')
    const now = this.now()
    const normalized = normalizeObservationRequest(request, now)
    if (!this.repository.findObservationByRequestId(normalized.requestId) && leg.status !== 'OPEN') {
      throw new WheelServiceError('LEG_NOT_OBSERVABLE', '只有 OPEN Wheel 持仓可以记录观察', 'legId')
    }
    if (leg.strategy !== 'CASH_SECURED_PUT' && leg.strategy !== 'COVERED_CALL') {
      throw new WheelServiceError('INVALID_INPUT', 'Wheel 持仓策略无效', 'legId')
    }
    const monitoring = calculateWheelMonitoring({
      strategy: leg.strategy, contracts: leg.contracts, openOptionPriceCents: leg.optionPriceCents,
      openingFeesCents: leg.feesCents ?? 0, strikePriceCents: leg.strikePriceCents,
      ...(leg.input.shareCostCents === undefined ? {} : { shareCostCents: leg.input.shareCostCents }),
      profitTargetPriceCents: leg.profitTargetPriceCents ?? leg.optionPriceCents,
      currentUnderlyingPriceCents: normalized.underlyingPriceCents,
      ...(normalized.optionMarkPriceCents === undefined ? {} : { optionMarkPriceCents: normalized.optionMarkPriceCents }),
      ...(normalized.estimatedCloseFeesCents === undefined ? {} : { estimatedCloseFeesCents: normalized.estimatedCloseFeesCents }),
      ...(normalized.dteRemaining === undefined ? {} : { dteRemaining: normalized.dteRemaining }),
      marketDataAt: normalized.marketDataAt, underlyingSource: normalized.underlyingSource,
      ...(normalized.disciplineStatus === undefined ? {} : { disciplineStatus: normalized.disciplineStatus }),
    }, now)
    const flags = monitoring.flags
    const metrics = Object.freeze({
      optionUnrealizedPnlCents: monitoring.optionUnrealizedPnlCents,
      stockUnrealizedPnlCents: monitoring.stockUnrealizedPnlCents,
      combinedUnrealizedPnlCents: monitoring.combinedUnrealizedPnlCents,
      targetProgressBps: leg.profitTargetPriceCents === undefined ? null : monitoring.targetProgressBps,
      profitTargetReached: leg.profitTargetPriceCents === undefined ? null
        : flags.some(({ code }) => code === 'PROFIT_TARGET_REACHED'),
      strikeDistanceBps: monitoring.strikeDistanceBps,
    })
    const ruleVersion = 'wheel-observation-v1'
    const snapshotSha256 = createHash('sha256').update(canonicalJson({ legId, input: normalized, metrics, flags, ruleVersion })).digest('hex')
    try {
      return this.repository.appendObservation(legId, normalized, {
        id: randomUUID(), observedAt: now.toISOString(), metrics, flags, ruleVersion, snapshotSha256,
      })
    } catch (error) {
      if (error instanceof WheelObservationRepositoryError) {
        throw new WheelServiceError(error.code, error.code === 'CONFLICTING_REQUEST'
          ? 'requestId 已用于不同的 Wheel 观察记录' : error.code === 'LEG_NOT_FOUND'
            ? 'Wheel 持仓不存在' : '只有 OPEN Wheel 持仓可以记录观察', error.code === 'CONFLICTING_REQUEST' ? 'requestId' : 'legId')
      }
      throw error
    }
  }

  getObservations(legId: string, limit: number): readonly StoredWheelLegObservation[] {
    if (!this.repository.findLeg(legId)) throw new WheelServiceError('LEG_NOT_FOUND', 'Wheel 持仓不存在', 'legId')
    return this.repository.listObservations(legId, Math.min(100, Math.max(1, Math.trunc(limit))))
  }

  private symbol(value: string): string {
    try { return normalizeMarketSymbol(value) } catch { throw new WheelServiceError('INVALID_SYMBOL', '市场代码格式无效', 'symbol') }
  }
}

function normalizeObservationRequest(request: AppendWheelLegObservation, now: Date): AppendWheelLegObservation {
  if (!isRfc3339(request.marketDataAt)) throw new WheelServiceError('INVALID_INPUT', 'marketDataAt 必须是 RFC3339 时间', 'marketDataAt')
  const marketTime = new Date(request.marketDataAt).getTime()
  if (marketTime > now.getTime() + 5 * 60_000) throw new WheelServiceError('INVALID_INPUT', 'marketDataAt 不能超过服务端时间 5 分钟', 'marketDataAt')
  assertObservationInteger(request.underlyingPriceCents, 'underlyingPriceCents', 1, 1_000_000_000)
  if (request.optionMarkPriceCents !== undefined) assertObservationInteger(request.optionMarkPriceCents, 'optionMarkPriceCents', 0, 1_000_000_000)
  if (request.dteRemaining !== undefined) assertObservationInteger(request.dteRemaining, 'dteRemaining', 0, 365)
  if (request.estimatedCloseFeesCents !== undefined) assertObservationInteger(request.estimatedCloseFeesCents, 'estimatedCloseFeesCents', 0, 1_000_000_000)
  if (request.underlyingSource !== undefined && request.underlyingSource !== 'MANUAL' && request.underlyingSource !== 'ALPACA_INDICATIVE') {
    throw new WheelServiceError('INVALID_INPUT', 'underlyingSource 无效', 'underlyingSource')
  }
  if (request.disciplineStatus !== undefined && !['ON_PLAN', 'DEVIATED', 'REVIEW_NEEDED'].includes(request.disciplineStatus)) {
    throw new WheelServiceError('INVALID_INPUT', 'disciplineStatus 无效', 'disciplineStatus')
  }
  if (request.note !== undefined && (typeof request.note !== 'string' || request.note.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(request.note))) {
    throw new WheelServiceError('INVALID_INPUT', 'note 必须是不超过 500 个字符的纯文本', 'note')
  }
  return Object.freeze({
    requestId: request.requestId.toLowerCase(), marketDataAt: new Date(marketTime).toISOString(),
    underlyingPriceCents: request.underlyingPriceCents,
    ...(request.optionMarkPriceCents === undefined ? {} : { optionMarkPriceCents: request.optionMarkPriceCents }),
    ...(request.dteRemaining === undefined ? {} : { dteRemaining: request.dteRemaining }),
    ...(request.estimatedCloseFeesCents === undefined ? {} : { estimatedCloseFeesCents: request.estimatedCloseFeesCents }),
    underlyingSource: request.underlyingSource ?? 'MANUAL',
    ...(request.disciplineStatus === undefined ? {} : { disciplineStatus: request.disciplineStatus }),
    ...(request.note === undefined ? {} : { note: request.note }),
  })
}

function isRfc3339(value: string): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false
  return Number.isFinite(new Date(value).getTime())
}

function assertObservationInteger(value: unknown, field: string, min: number, max: number): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new WheelServiceError('INVALID_INPUT', `${field} 超出允许范围`, field)
  }
}


function normalizeInput(input: CreateWheelLegRequest['input']): CreateWheelLegRequest['input'] {
  return Object.freeze({ ...input, symbol: normalizeMarketSymbol(input.symbol) })
}

function deriveCoveredCallInput(
  repository: SqliteWheelRepository,
  cycleId: string,
  input: CreateWheelLegRequest['input'],
): CreateWheelLegRequest['input'] {
  if (input.strategy !== 'COVERED_CALL' || (input.sharesHeld !== undefined && input.shareCostCents !== undefined)) return input
  const assignedPut = repository.findLatestAssignedPut(cycleId)
  if (!assignedPut) return input
  const assignedShares = assignedPut.contracts * 100
  const netPremiumCents = assignedPut.optionPriceCents * assignedShares - (assignedPut.feesCents ?? 0)
  const effectiveShareCostCents = assignedPut.strikePriceCents - Math.floor(netPremiumCents / assignedShares)
  return Object.freeze({
    ...input,
    sharesHeld: input.sharesHeld ?? assignedShares,
    shareCostCents: input.shareCostCents ?? effectiveShareCostCents,
  })
}

function toRuleSettings(settings: WheelSettings): WheelRuleSettings {
  return Object.freeze({
    dteMin: settings.dteMin ?? DEFAULT_WHEEL_RULE_SETTINGS.dteMin,
    dteMax: settings.dteMax ?? DEFAULT_WHEEL_RULE_SETTINGS.dteMax,
    deltaMinBps: settings.deltaMinBps ?? DEFAULT_WHEEL_RULE_SETTINGS.deltaMinBps,
    deltaMaxBps: settings.deltaMaxBps ?? DEFAULT_WHEEL_RULE_SETTINGS.deltaMaxBps,
    ivMinBps: settings.ivMinBps ?? DEFAULT_WHEEL_RULE_SETTINGS.ivMinBps,
    ivMaxBps: settings.ivMaxBps ?? DEFAULT_WHEEL_RULE_SETTINGS.ivMaxBps,
    profitTargetBps: settings.profitTargetBps ?? DEFAULT_WHEEL_RULE_SETTINGS.profitTargetBps,
  })
}

function evaluationSnapshot(evaluation: WheelEvaluation): Readonly<Record<string, unknown>> {
  return Object.freeze({ status: evaluation.status, ready: evaluation.ready, checks: evaluation.checks, calculation: evaluation.calculation, ruleVersion: evaluation.ruleVersion })
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).filter(([, child]) => child !== undefined)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(',')}}`
  return JSON.stringify(value)
}
