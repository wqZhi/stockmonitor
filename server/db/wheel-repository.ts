import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

import type {
  CreateWheelCycleRequest,
  RecordWheelLegEventRequest,
  SaveWheelSettingsRequest,
  WheelCycle,
  WheelLeg,
  WheelLegInput,
  WheelWorkspaceData,
  WheelSettings,
  RecordWheelLegObservationRequest,
  WheelLegObservation,
  WheelObservationFlag,
  WheelObservationMetrics,
  WheelObservationSource,
  WheelObservationDisciplineStatus,
} from '../../src/api/wheel.ts'

export interface StoredWheelLeg extends WheelLeg {
  readonly requestId: string
  readonly input: WheelLegInput
  readonly evaluation: Readonly<Record<string, unknown>>
  readonly snapshotSha256: string
}

export interface StoredWheelCycle extends WheelCycle {
  readonly requestId: string
  readonly strategy: CreateWheelCycleRequest['strategy']
}

export interface StoredWheelEvent {
  readonly legId: string
  readonly event: RecordWheelLegEventRequest['event']
  readonly payload: Readonly<Record<string, unknown>>
}

export type AppendWheelLegObservation = RecordWheelLegObservationRequest

export interface StoredWheelLegObservation extends WheelLegObservation {
  readonly requestId: string
  readonly ruleVersion: string
  readonly snapshotSha256: string
}

export interface AppendWheelLegObservationSnapshot {
  readonly id: string
  readonly observedAt: string
  readonly metrics: WheelObservationMetrics
  readonly flags: readonly WheelObservationFlag[]
  readonly ruleVersion: string
  readonly snapshotSha256: string
}

export class WheelObservationRepositoryError extends Error {
  constructor(readonly code: 'CONFLICTING_REQUEST' | 'LEG_NOT_OBSERVABLE' | 'LEG_NOT_FOUND', message: string) {
    super(message)
    this.name = 'WheelObservationRepositoryError'
  }
}

export class WheelEventRepositoryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WheelEventRepositoryError'
  }
}

interface CycleRow {
  id: string; request_id: string; symbol: string; strategy: CreateWheelCycleRequest['strategy']; status: string
  notes: string | null; created_at: string; closed_at: string | null
}

interface LegRow {
  id: string; request_id: string; cycle_id: string; strategy: WheelLeg['strategy']; symbol: string; status: WheelLeg['status']
  contracts: number; underlying_price_cents: number; strike_price_cents: number; option_price_cents: number
  bid_cents: number; ask_cents: number; limit_price_cents: number; fees_cents: number; dte: number
  delta_bps: number; iv_bps: number; iv_percentile_bps: number; market_data_at: string | null
  event_check: WheelLegInput['eventCheck']; coverage_confirmed: number; assignment_plan_confirmed: number
  standard_contract_confirmed: number; shares_held: number | null; share_cost_cents: number | null
  opened_at: string; closed_at: string | null; realized_net_pnl_cents: number | null
  profit_target_price_cents: number | null; input_snapshot_json: string; evaluation_snapshot_json: string
  rule_version: string; snapshot_sha256: string
}

interface SettingsRow {
  dte_min: number; dte_max: number; delta_min_bps: number; delta_max_bps: number
  iv_min_bps: number; iv_max_bps: number; profit_target_bps: number; rule_version: string; last_request_id: string | null; updated_at: string
}

interface ObservationRow {
  id: string; leg_id: string; request_id: string; observed_at: string; market_data_at: string
  underlying_price_cents: number; option_mark_price_cents: number | null; dte_remaining: number | null
  estimated_close_fees_cents: number | null; underlying_source: 'MANUAL' | 'ALPACA_INDICATIVE' | null
  discipline_status: WheelObservationDisciplineStatus | null
  note: string | null; payload_json: string; metrics_json: string; flags_json: string
  rule_version: string; snapshot_sha256: string; created_at: string
}

export class SqliteWheelRepository {
  constructor(private readonly database: DatabaseSync) {}

  getSettings(): WheelSettings {
    const row = this.database.prepare(`SELECT dte_min, dte_max, delta_min_bps, delta_max_bps,
      iv_min_bps, iv_max_bps, profit_target_bps, rule_version, last_request_id, updated_at
      FROM wheel_settings WHERE id = 'local'`).get() as unknown as SettingsRow | undefined
    if (!row) return Object.freeze({ dteMin: 30, dteMax: 45, deltaMinBps: 1500, deltaMaxBps: 2500, ivMinBps: 2000, ivMaxBps: 3500, profitTargetBps: 5000, ruleVersion: 'wheel-paper-v1' })
    return Object.freeze({ dteMin: row.dte_min, dteMax: row.dte_max, deltaMinBps: row.delta_min_bps, deltaMaxBps: row.delta_max_bps,
      ivMinBps: row.iv_min_bps, ivMaxBps: row.iv_max_bps, profitTargetBps: row.profit_target_bps, ruleVersion: row.rule_version })
  }

  saveSettings(request: SaveWheelSettingsRequest, updatedAt: string): WheelSettings {
    const settingsRow = this.database.prepare(`SELECT dte_min, dte_max, delta_min_bps, delta_max_bps,
      iv_min_bps, iv_max_bps, profit_target_bps, rule_version, last_request_id, updated_at
      FROM wheel_settings WHERE id = 'local'`).get() as unknown as SettingsRow | undefined
    const current = this.getSettings()
    if (settingsRow?.last_request_id === request.requestId.toLowerCase()) return current
    const next = {
      dteMin: request.dteMin ?? current.dteMin ?? 30, dteMax: request.dteMax ?? current.dteMax ?? 45,
      deltaMinBps: request.deltaMinBps ?? current.deltaMinBps ?? 1500, deltaMaxBps: request.deltaMaxBps ?? current.deltaMaxBps ?? 2500,
      ivMinBps: request.ivMinBps ?? current.ivMinBps ?? 2000, ivMaxBps: request.ivMaxBps ?? current.ivMaxBps ?? 3500,
      profitTargetBps: request.profitTargetBps ?? current.profitTargetBps ?? 5000, ruleVersion: request.ruleVersion ?? current.ruleVersion ?? 'wheel-paper-v1',
    }
    this.database.prepare(`UPDATE wheel_settings SET dte_min = ?, dte_max = ?, delta_min_bps = ?, delta_max_bps = ?,
      iv_min_bps = ?, iv_max_bps = ?, profit_target_bps = ?, rule_version = ?, last_request_id = ?, updated_at = ? WHERE id = 'local'`).run(
      next.dteMin, next.dteMax, next.deltaMinBps, next.deltaMaxBps, next.ivMinBps, next.ivMaxBps, next.profitTargetBps, next.ruleVersion, request.requestId.toLowerCase(), updatedAt,
    )
    return Object.freeze(next)
  }

  findCycleByRequestId(requestId: string): StoredWheelCycle | undefined {
    const row = this.database.prepare('SELECT * FROM wheel_cycles WHERE request_id = ?').get(requestId) as unknown as CycleRow | undefined
    return row ? mapCycle(row) : undefined
  }

  findCycle(id: string): StoredWheelCycle | undefined {
    const row = this.database.prepare('SELECT * FROM wheel_cycles WHERE id = ?').get(id) as unknown as CycleRow | undefined
    return row ? mapCycle(row) : undefined
  }

  createCycle(request: CreateWheelCycleRequest, id: string, createdAt: string): StoredWheelCycle {
    const existing = this.findCycleByRequestId(request.requestId)
    if (existing) return existing
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.insertCycle(request, id, createdAt)
      this.database.exec('COMMIT')
      return this.findCycle(id) as StoredWheelCycle
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  findLegByRequestId(requestId: string): StoredWheelLeg | undefined {
    const row = this.database.prepare('SELECT * FROM wheel_legs WHERE request_id = ?').get(requestId) as unknown as LegRow | undefined
    return row ? mapLeg(row) : undefined
  }

  findLeg(id: string): StoredWheelLeg | undefined {
    const row = this.database.prepare('SELECT * FROM wheel_legs WHERE id = ?').get(id) as unknown as LegRow | undefined
    return row ? mapLeg(row) : undefined
  }

  findLatestAssignedPut(cycleId: string): StoredWheelLeg | undefined {
    const row = this.database.prepare(`SELECT * FROM wheel_legs
      WHERE cycle_id = ? AND strategy = 'CASH_SECURED_PUT' AND status = 'ASSIGNED'
      ORDER BY opened_at DESC, rowid DESC LIMIT 1`).get(cycleId) as unknown as LegRow | undefined
    return row ? mapLeg(row) : undefined
  }

  listWorkspace(symbol: string, limit: number): WheelWorkspaceData {
    const cycles = (this.database.prepare(`SELECT * FROM wheel_cycles WHERE symbol = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(symbol, limit) as unknown as CycleRow[]).map(mapCycle)
    const legs = (this.database.prepare(`SELECT * FROM wheel_legs WHERE symbol = ? ORDER BY opened_at DESC, rowid DESC LIMIT ?`).all(symbol, limit) as unknown as LegRow[]).map(mapLeg)
    return Object.freeze({ cycles: Object.freeze(cycles), legs: Object.freeze(legs), settings: this.getSettings() })
  }

  createLeg(input: WheelLegInput, cycleId: string, requestId: string, id: string, openedAt: string,
    evaluation: Readonly<Record<string, unknown>>, profitTargetPriceCents: number | null, ruleVersion: string, snapshotSha256: string): StoredWheelLeg {
    const existing = this.findLegByRequestId(requestId)
    if (existing) return existing
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.insertLeg(input, cycleId, requestId, id, openedAt, evaluation, profitTargetPriceCents, ruleVersion, snapshotSha256)
      this.database.prepare('UPDATE wheel_cycles SET status = ? WHERE id = ?').run(input.strategy === 'CASH_SECURED_PUT' ? 'PUT_OPEN' : 'CALL_OPEN', cycleId)
      this.database.exec('COMMIT')
      return this.findLeg(id) as StoredWheelLeg
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  createCycleAndLeg(cycleRequest: CreateWheelCycleRequest, legInput: WheelLegInput, legRequestId: string,
    cycleId: string, legId: string, openedAt: string, evaluation: Readonly<Record<string, unknown>>,
    profitTargetPriceCents: number | null, ruleVersion: string, snapshotSha256: string): { readonly cycle: StoredWheelCycle; readonly leg: StoredWheelLeg } {
    const existingLeg = this.findLegByRequestId(legRequestId)
    if (existingLeg) {
      const existingCycle = this.findCycle(existingLeg.cycleId)
      if (!existingCycle) throw new Error('Wheel 周期不存在')
      return Object.freeze({ cycle: existingCycle, leg: existingLeg })
    }
    const existingCycle = this.findCycleByRequestId(cycleRequest.requestId)
    if (existingCycle) {
      const leg = this.createLeg(legInput, existingCycle.id, legRequestId, legId, openedAt, evaluation, profitTargetPriceCents, ruleVersion, snapshotSha256)
      return Object.freeze({ cycle: this.findCycle(existingCycle.id) as StoredWheelCycle, leg })
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.insertCycle(cycleRequest, cycleId, openedAt)
      this.insertLeg(legInput, cycleId, legRequestId, legId, openedAt, evaluation, profitTargetPriceCents, ruleVersion, snapshotSha256)
      this.database.prepare('UPDATE wheel_cycles SET status = ? WHERE id = ?').run(legInput.strategy === 'CASH_SECURED_PUT' ? 'PUT_OPEN' : 'CALL_OPEN', cycleId)
      this.database.exec('COMMIT')
      return Object.freeze({ cycle: this.findCycle(cycleId) as StoredWheelCycle, leg: this.findLeg(legId) as StoredWheelLeg })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private insertCycle(request: CreateWheelCycleRequest, id: string, createdAt: string): void {
    this.database.prepare(`INSERT INTO wheel_cycles (id, request_id, symbol, strategy, status, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, request.requestId, request.symbol, request.strategy,
      request.strategy === 'CASH_SECURED_PUT' ? 'CASH' : 'SHARES_HELD', request.notes ?? null, createdAt)
  }

  private insertLeg(input: WheelLegInput, cycleId: string, requestId: string, id: string, openedAt: string,
    evaluation: Readonly<Record<string, unknown>>, profitTargetPriceCents: number | null, ruleVersion: string, snapshotSha256: string): void {
    this.database.prepare(`INSERT INTO wheel_legs (
      id, request_id, cycle_id, strategy, symbol, status, contracts, underlying_price_cents, strike_price_cents,
      option_price_cents, bid_cents, ask_cents, limit_price_cents, fees_cents, dte, delta_bps, iv_bps,
      iv_percentile_bps, market_data_at, event_check, coverage_confirmed, assignment_plan_confirmed,
      standard_contract_confirmed, shares_held, share_cost_cents, opened_at, profit_target_price_cents,
      input_snapshot_json, evaluation_snapshot_json, rule_version, snapshot_sha256
    ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, requestId, cycleId, input.strategy, input.symbol, input.contracts, input.underlyingPriceCents,
      input.strikePriceCents, input.optionPriceCents, input.bidCents, input.askCents, input.limitPriceCents,
      input.feesCents, input.dte, input.deltaBps, input.ivBps, input.ivPercentileBps, input.marketDataAt ?? null,
      input.eventCheck, input.coverageConfirmed ? 1 : 0, input.assignmentPlanConfirmed ? 1 : 0,
      input.standardContractConfirmed ? 1 : 0, input.sharesHeld ?? null, input.shareCostCents ?? null, openedAt,
      profitTargetPriceCents, JSON.stringify(input), JSON.stringify(evaluation), ruleVersion, snapshotSha256,
    )
  }

  findEventByRequestId(requestId: string): StoredWheelEvent | undefined {
    const row = this.database.prepare('SELECT leg_id, event, payload_json FROM wheel_leg_events WHERE request_id = ?').get(requestId) as unknown as { leg_id: string; event: RecordWheelLegEventRequest['event']; payload_json: string } | undefined
    if (!row) return undefined
    return Object.freeze({ legId: row.leg_id, event: row.event, payload: Object.freeze(JSON.parse(row.payload_json) as Record<string, unknown>) })
  }

  recordEvent(leg: StoredWheelLeg, request: RecordWheelLegEventRequest, result: { legStatus: WheelLeg['status']; cycleStatus: string }, occurredAt: string): StoredWheelLeg {
    const existingEvent = this.findEventByRequestId(request.requestId)
    if (existingEvent) {
      if (existingEvent.legId !== leg.id || existingEvent.event !== request.event || canonicalJson(existingEvent.payload) !== canonicalJson(request)) throw new Error('Wheel event requestId 已用于不同事件')
      return this.findLeg(leg.id) as StoredWheelLeg
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const current = this.database.prepare('SELECT status FROM wheel_legs WHERE id = ?').get(leg.id) as { status?: string } | undefined
      if (!current) throw new Error('Wheel leg does not exist')
      if (current.status !== 'OPEN') throw new WheelEventRepositoryError('Wheel terminal events require an OPEN leg')
      this.database.prepare(`INSERT INTO wheel_leg_events (id, leg_id, request_id, event, occurred_at,
        underlying_price_cents, option_price_cents, fees_cents, note, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        randomUUID(), leg.id, request.requestId, request.event, occurredAt,
        request.underlyingPriceCents ?? null, request.optionPriceCents ?? null, request.feesCents ?? null,
        request.note ?? null, JSON.stringify(request), occurredAt,
      )
      const optionPnlCents = request.optionPriceCents === undefined ? null
        : ((leg.input.optionPriceCents - request.optionPriceCents) * leg.input.contracts * 100) - leg.input.feesCents - (request.feesCents ?? 0)
      const realizedNetPnlCents = optionPnlCents !== null && request.event === 'CALLED_AWAY' && leg.strategy === 'COVERED_CALL'
        ? optionPnlCents + (leg.input.strikePriceCents - (leg.input.shareCostCents ?? leg.input.strikePriceCents)) * leg.input.contracts * 100
        : optionPnlCents
      const update = this.database.prepare(`UPDATE wheel_legs SET status = ?, closed_at = CASE WHEN ? IN ('CLOSED', 'EXPIRED', 'ASSIGNED', 'CALLED_AWAY', 'CANCELLED') THEN ? ELSE closed_at END,
        realized_net_pnl_cents = CASE WHEN ? IS NOT NULL THEN ? ELSE realized_net_pnl_cents END WHERE id = ? AND status = 'OPEN'`).run(
        result.legStatus, result.legStatus, occurredAt, realizedNetPnlCents === null ? null : 1,
        realizedNetPnlCents, leg.id,
      )
      if (update.changes !== 1) throw new WheelEventRepositoryError('Wheel terminal events require an OPEN leg')
      this.database.prepare('UPDATE wheel_cycles SET status = ?, closed_at = CASE WHEN ? IN (\'CLOSED\', \'CASH\') THEN ? ELSE closed_at END WHERE id = ?')
        .run(result.cycleStatus, result.cycleStatus, occurredAt, leg.cycleId)
      this.database.exec('COMMIT')
      return this.findLeg(leg.id) as StoredWheelLeg
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  findObservationByRequestId(requestId: string): StoredWheelLegObservation | undefined {
    const row = this.database.prepare('SELECT * FROM wheel_leg_observations WHERE request_id = ?')
      .get(requestId) as unknown as ObservationRow | undefined
    return row ? mapObservation(row) : undefined
  }

  appendObservation(
    legId: string,
    input: AppendWheelLegObservation,
    snapshot: AppendWheelLegObservationSnapshot,
  ): Readonly<{ created: boolean; observation: StoredWheelLegObservation }> {
    const existing = this.findObservationByRequestId(input.requestId)
    if (existing) return this.replayedObservation(existing, legId, input)

    this.database.exec('BEGIN IMMEDIATE')
    try {
      const replay = this.findObservationByRequestId(input.requestId)
      if (replay) {
        const result = this.replayedObservation(replay, legId, input)
        this.database.exec('COMMIT')
        return result
      }
      const leg = this.database.prepare('SELECT status FROM wheel_legs WHERE id = ?').get(legId) as { status?: string } | undefined
      if (!leg) throw new WheelObservationRepositoryError('LEG_NOT_FOUND', 'Wheel leg does not exist')
      if (leg.status !== 'OPEN') throw new WheelObservationRepositoryError('LEG_NOT_OBSERVABLE', 'Wheel observations require an OPEN leg')
      this.database.prepare(`INSERT INTO wheel_leg_observations (
        id, leg_id, request_id, observed_at, market_data_at, underlying_price_cents,
        option_mark_price_cents, dte_remaining, estimated_close_fees_cents, underlying_source, discipline_status, note,
        payload_json, metrics_json, flags_json, rule_version, snapshot_sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        snapshot.id, legId, input.requestId, snapshot.observedAt, input.marketDataAt, input.underlyingPriceCents,
        input.optionMarkPriceCents ?? null, input.dteRemaining ?? null, input.estimatedCloseFeesCents ?? null,
        input.underlyingSource ?? null, input.disciplineStatus ?? null, input.note ?? null,
        canonicalJson(input), canonicalJson(snapshot.metrics), canonicalJson(snapshot.flags),
        snapshot.ruleVersion, snapshot.snapshotSha256, snapshot.observedAt,
      )
      const observation = this.findObservationByRequestId(input.requestId)
      if (!observation) throw new Error('Wheel observation was not persisted')
      this.database.exec('COMMIT')
      return Object.freeze({ created: true, observation })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listObservations(legId: string, limit: number): readonly StoredWheelLegObservation[] {
    const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)))
    const rows = this.database.prepare(`SELECT * FROM wheel_leg_observations
      WHERE leg_id = ? ORDER BY observed_at DESC, id DESC LIMIT ?`).all(legId, boundedLimit) as unknown as ObservationRow[]
    return Object.freeze(rows.map(mapObservation))
  }

  private replayedObservation(existing: StoredWheelLegObservation, legId: string, input: AppendWheelLegObservation) {
    const storedPayload = this.database.prepare('SELECT payload_json FROM wheel_leg_observations WHERE id = ?')
      .get(existing.id) as { payload_json: string } | undefined
    if (existing.legId !== legId || storedPayload?.payload_json !== canonicalJson(input)) {
      throw new WheelObservationRepositoryError('CONFLICTING_REQUEST', 'Wheel observation requestId 已用于不同记录')
    }
    return Object.freeze({ created: false, observation: existing })
  }

}

function mapCycle(row: CycleRow): StoredWheelCycle {
  return Object.freeze({ id: row.id, requestId: row.request_id, symbol: row.symbol as WheelCycle['symbol'], strategy: row.strategy,
    status: row.status, createdAt: row.created_at, ...(row.closed_at ? { closedAt: row.closed_at } : {}), ...(row.notes ? { notes: row.notes } : {}) })
}

function mapLeg(row: LegRow): StoredWheelLeg {
  const input = JSON.parse(row.input_snapshot_json) as WheelLegInput
  const evaluation = JSON.parse(row.evaluation_snapshot_json) as Readonly<Record<string, unknown>>
  return Object.freeze({ id: row.id, requestId: row.request_id, cycleId: row.cycle_id, strategy: row.strategy, symbol: row.symbol as WheelLeg['symbol'],
    status: row.status, strikePriceCents: row.strike_price_cents, optionPriceCents: row.option_price_cents, contracts: row.contracts,
    openedAt: row.opened_at, ...(row.closed_at ? { closedAt: row.closed_at } : {}), ...(row.profit_target_price_cents === null ? {} : { profitTargetPriceCents: row.profit_target_price_cents }),
    ...(row.realized_net_pnl_cents === null ? {} : { realizedNetPnlCents: row.realized_net_pnl_cents }), feesCents: row.fees_cents,
    input: Object.freeze(input), evaluation: Object.freeze(evaluation), snapshotSha256: row.snapshot_sha256 })
}

function mapObservation(row: ObservationRow): StoredWheelLegObservation {
  const metrics = Object.freeze(JSON.parse(row.metrics_json) as WheelObservationMetrics)
  const flags = Object.freeze((JSON.parse(row.flags_json) as WheelObservationFlag[]).map((flag) => Object.freeze(flag)))
  return Object.freeze({
    id: row.id, legId: row.leg_id, requestId: row.request_id, observedAt: row.observed_at,
    marketDataAt: row.market_data_at, underlyingPriceCents: row.underlying_price_cents,
    ...(row.option_mark_price_cents === null ? {} : { optionMarkPriceCents: row.option_mark_price_cents }),
    ...(row.dte_remaining === null ? {} : { dteRemaining: row.dte_remaining }),
    ...(row.estimated_close_fees_cents === null ? {} : { estimatedCloseFeesCents: row.estimated_close_fees_cents }),
    underlyingSource: row.underlying_source ?? 'MANUAL',
    ...(row.discipline_status === null ? {} : { disciplineStatus: row.discipline_status }),
    ...(row.note === null ? {} : { note: row.note }), metrics, flags,
    ruleVersion: row.rule_version, snapshotSha256: row.snapshot_sha256,
  })
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).filter(([, child]) => child !== undefined)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(',')}}`
  return JSON.stringify(value)
}
