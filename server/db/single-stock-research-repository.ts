import type { DatabaseSync } from 'node:sqlite'

import type { RegimeConfidence, RegimeType } from '../../src/data/regime.ts'
import { normalizeMarketSymbol } from '../../src/types.ts'
import { NYSE_CALENDAR_VERSION } from '../market/nyse-calendar.ts'
import { OUTCOME_METHOD_VERSION } from '../single-stock/research-rules.ts'
import type { ForwardHorizon } from '../single-stock/research-outcomes.ts'

export type ResearchRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED'
export type ResearchOutcomeStatus = 'PENDING' | 'RESOLVED'

export interface ResearchRun {
  readonly id: string
  readonly cycleKey: string
  readonly runDate: string
  readonly startedAt: string
  readonly completedAt: string | null
  readonly status: ResearchRunStatus
  readonly errorMessage: string | null
  readonly observationsCreated: number
  readonly outcomesResolved: number
  readonly ruleVersion: string
  readonly methodVersion: typeof OUTCOME_METHOD_VERSION
  readonly calendarVersion: typeof NYSE_CALENDAR_VERSION
  readonly inputWatermark: string
}

export interface StartResearchRunInput {
  readonly id: string
  readonly cycleKey: string
  readonly runDate: string
  readonly startedAt: string
  readonly ruleVersion: string
  readonly inputWatermark: string
}

export type ResearchRunStart = Readonly<{
  state: 'ACTIVE' | 'ALREADY_ACTIVE' | 'ALREADY_COMPLETED'
  run: ResearchRun
}>

export interface AppendResearchObservationInput {
  readonly runId: string
  readonly symbol: string
  readonly observedSessionDate: string
  readonly observedAt: string
  readonly marketDataAt: string
  readonly stockClose: number
  readonly spyClose: number
  readonly return20dPct: number
  readonly spyReturn20dPct: number
  readonly relativeStrength20dPct: number
  readonly relativeVolume20d: number
  readonly realizedVolatility20dPct: number
  readonly regimeName: RegimeType
  readonly regimeConfidence: RegimeConfidence
  readonly ruleVersion: string
  readonly outcomeMethodVersion: typeof OUTCOME_METHOD_VERSION
  readonly ruleSnapshotJson: string
  readonly inputSnapshotJson: string
  readonly snapshotSha256: string
}

export interface ResearchObservation extends AppendResearchObservationInput {
  readonly id: number
}

export interface ResearchOutcome {
  readonly observationId: number
  readonly horizon: ForwardHorizon
  readonly status: ResearchOutcomeStatus
  readonly resolvedAt: string | null
  readonly resolvedSessionDate: string | null
  readonly stockClose: number | null
  readonly spyClose: number | null
  readonly stockReturnPct: number | null
  readonly spyReturnPct: number | null
  readonly excessReturnPct: number | null
}

export interface ResolveResearchOutcomeInput {
  readonly observationId: number
  readonly horizon: ForwardHorizon
  readonly targetSessionDate: string
  readonly resolvedAt: string
  readonly stockClose: number
  readonly spyClose: number
  readonly stockReturnPct: number
  readonly spyReturnPct: number
  readonly excessReturnPct: number
}

interface ResearchRunRow {
  id: string
  cycle_key: string
  run_date: string
  started_at: string
  completed_at: string | null
  status: ResearchRunStatus
  error_message: string | null
  observations_created: number
  outcomes_resolved: number
  rule_version: string
  method_version: typeof OUTCOME_METHOD_VERSION
  calendar_version: typeof NYSE_CALENDAR_VERSION
  input_watermark: string
}

interface ResearchObservationRow {
  id: number
  run_id: string
  symbol: string
  observed_session_date: string
  observed_at: string
  market_data_at: string
  stock_close: number
  spy_close: number
  return_20d_pct: number
  spy_return_20d_pct: number
  relative_strength_20d_pct: number
  relative_volume_20d: number
  realized_volatility_20d_pct: number
  regime_name: RegimeType
  regime_confidence: RegimeConfidence
  rule_version: string
  outcome_method_version: typeof OUTCOME_METHOD_VERSION
  rule_snapshot_json: string
  input_snapshot_json: string
  snapshot_sha256: string
}

interface ResearchOutcomeRow {
  observation_id: number
  horizon: ForwardHorizon
  status: ResearchOutcomeStatus
  resolved_at: string | null
  resolved_session_date: string | null
  stock_close: number | null
  spy_close: number | null
  stock_return_pct: number | null
  spy_return_pct: number | null
  excess_return_pct: number | null
}

export class SqliteSingleStockResearchRepository {
  constructor(private readonly database: DatabaseSync) {}

  startRun(input: StartResearchRunInput): ResearchRunStart {
    validateStartRun(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.findRunByDateAndRule(input.runDate, input.ruleVersion)
        ?? this.findRunByCycleKey(input.cycleKey, input.ruleVersion)
      if (existing?.status === 'COMPLETED') {
        this.database.exec('COMMIT')
        return Object.freeze({ state: 'ALREADY_COMPLETED', run: existing })
      }
      if (existing?.status === 'RUNNING') {
        this.database.exec('COMMIT')
        return Object.freeze({ state: 'ALREADY_ACTIVE', run: existing })
      }
      if (existing?.status === 'FAILED') {
        this.database.prepare(`UPDATE single_stock_research_runs SET
          started_at = ?, completed_at = NULL, status = 'RUNNING', error_message = NULL,
          observations_created = 0, outcomes_resolved = 0, rule_version = ?,
          method_version = ?, calendar_version = ?, input_watermark = ? WHERE id = ?`).run(
          input.startedAt, input.ruleVersion, OUTCOME_METHOD_VERSION, NYSE_CALENDAR_VERSION,
          input.inputWatermark, existing.id,
        )
        const run = this.findRunById(existing.id) as ResearchRun
        this.database.exec('COMMIT')
        return Object.freeze({ state: 'ACTIVE', run })
      }
      this.database.prepare(`INSERT INTO single_stock_research_runs (
        id, cycle_key, run_date, started_at, status, rule_version, method_version, calendar_version, input_watermark
      ) VALUES (?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?)`).run(
        input.id, input.cycleKey, input.runDate, input.startedAt, input.ruleVersion,
        OUTCOME_METHOD_VERSION, NYSE_CALENDAR_VERSION, input.inputWatermark,
      )
      const run = this.findRunById(input.id) as ResearchRun
      this.database.exec('COMMIT')
      return Object.freeze({ state: 'ACTIVE', run })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  completeRun(id: string, completedAt: string, observationsCreated: number, outcomesResolved: number): void {
    validateTimestamp(completedAt, 'completedAt')
    validateNonNegativeInteger(observationsCreated, 'observationsCreated')
    validateNonNegativeInteger(outcomesResolved, 'outcomesResolved')
    const result = this.database.prepare(`UPDATE single_stock_research_runs SET
      completed_at = ?, status = 'COMPLETED', error_message = NULL,
      observations_created = ?, outcomes_resolved = ? WHERE id = ? AND status = 'RUNNING'`).run(
      completedAt, observationsCreated, outcomesResolved, id,
    )
    if (result.changes !== 1) throw new Error('研究运行不存在或已结束')
  }

  failRun(id: string, failedAt: string, errorMessage: string): void {
    validateTimestamp(failedAt, 'failedAt')
    if (!errorMessage.trim() || errorMessage.length > 200) throw new Error('errorMessage 必须为 1–200 个字符')
    const result = this.database.prepare(`UPDATE single_stock_research_runs SET
      completed_at = ?, status = 'FAILED', error_message = ? WHERE id = ? AND status = 'RUNNING'`).run(
      failedAt, errorMessage, id,
    )
    if (result.changes !== 1) throw new Error('研究运行不存在或已结束')
  }

  appendObservation(input: AppendResearchObservationInput): Readonly<{ observation: ResearchObservation; inserted: boolean }> {
    const normalized = validateObservation(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO single_stock_research_observations (
        run_id, symbol, observed_session_date, observed_at, market_data_at, stock_close, spy_close,
        return_20d_pct, spy_return_20d_pct, relative_strength_20d_pct, relative_volume_20d,
        realized_volatility_20d_pct, regime_name, regime_confidence, rule_version,
        outcome_method_version, rule_snapshot_json, input_snapshot_json, snapshot_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        normalized.runId, normalized.symbol, normalized.observedSessionDate, normalized.observedAt,
        normalized.marketDataAt, normalized.stockClose, normalized.spyClose, normalized.return20dPct,
        normalized.spyReturn20dPct, normalized.relativeStrength20dPct, normalized.relativeVolume20d,
        normalized.realizedVolatility20dPct, normalized.regimeName, normalized.regimeConfidence,
        normalized.ruleVersion, normalized.outcomeMethodVersion, normalized.ruleSnapshotJson,
        normalized.inputSnapshotJson, normalized.snapshotSha256,
      )
      const row = this.database.prepare(`SELECT * FROM single_stock_research_observations
        WHERE symbol = ? AND observed_session_date = ? AND rule_version = ?`).get(
        normalized.symbol, normalized.observedSessionDate, normalized.ruleVersion,
      ) as unknown as ResearchObservationRow
      if (result.changes === 1) {
        this.database.prepare(`INSERT INTO single_stock_research_outcomes
          (observation_id, horizon, status) VALUES (?, 5, 'PENDING'), (?, 20, 'PENDING')`).run(row.id, row.id)
      }
      this.database.exec('COMMIT')
      return Object.freeze({ observation: mapObservation(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  resolveOutcome(input: ResolveResearchOutcomeInput): boolean {
    validateResolution(input)
    const result = this.database.prepare(`UPDATE single_stock_research_outcomes SET
      status = 'RESOLVED', resolved_at = ?, resolved_session_date = ?, stock_close = ?, spy_close = ?,
      stock_return_pct = ?, spy_return_pct = ?, excess_return_pct = ?
      WHERE observation_id = ? AND horizon = ? AND status = 'PENDING'`).run(
      input.resolvedAt, input.targetSessionDate, input.stockClose, input.spyClose,
      input.stockReturnPct, input.spyReturnPct, input.excessReturnPct,
      input.observationId, input.horizon,
    )
    return result.changes === 1
  }

  findRunById(id: string): ResearchRun | undefined {
    const row = this.database.prepare('SELECT * FROM single_stock_research_runs WHERE id = ?')
      .get(id) as unknown as ResearchRunRow | undefined
    return row ? mapRun(row) : undefined
  }

  findRunByCycleKey(cycleKey: string, ruleVersion?: string): ResearchRun | undefined {
    const raw: unknown = ruleVersion
      ? this.database.prepare(`SELECT * FROM single_stock_research_runs
        WHERE cycle_key = ? AND rule_version = ?`).get(cycleKey, ruleVersion)
      : this.database.prepare(`SELECT * FROM single_stock_research_runs
        WHERE cycle_key = ? ORDER BY started_at DESC LIMIT 1`).get(cycleKey)
    const row = raw as ResearchRunRow | undefined
    return row ? mapRun(row) : undefined
  }

  findRunByDateAndRule(runDate: string, ruleVersion: string): ResearchRun | undefined {
    const row = this.database.prepare(`SELECT * FROM single_stock_research_runs
      WHERE run_date = ? AND rule_version = ?`).get(runDate, ruleVersion) as unknown as ResearchRunRow | undefined
    return row ? mapRun(row) : undefined
  }

  listObservations(filters: Readonly<{ symbol?: string; ruleVersion?: string; limit?: number }> = {}): readonly ResearchObservation[] {
    const clauses: string[] = []
    const parameters: Array<string | number> = []
    if (filters.symbol) {
      clauses.push('symbol = ?')
      parameters.push(normalizeMarketSymbol(filters.symbol))
    }
    if (filters.ruleVersion) {
      clauses.push('rule_version = ?')
      parameters.push(filters.ruleVersion)
    }
    const limit = filters.limit ?? 1_000
    validatePositiveInteger(limit, 'limit')
    parameters.push(limit)
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.database.prepare(`SELECT * FROM single_stock_research_observations ${where}
      ORDER BY observed_session_date DESC, id DESC LIMIT ?`).all(...parameters) as unknown as ResearchObservationRow[]
    return Object.freeze(rows.map(mapObservation))
  }

  listPendingOutcomeSymbols(ruleVersion: string): readonly string[] {
    if (!ruleVersion.trim()) throw new Error('ruleVersion 不能为空')
    const rows = this.database.prepare(`SELECT DISTINCT observation.symbol AS symbol
      FROM single_stock_research_observations observation
      JOIN single_stock_research_outcomes outcome ON outcome.observation_id = observation.id
      WHERE observation.rule_version = ? AND outcome.status = 'PENDING'
      ORDER BY observation.symbol`).all(ruleVersion) as unknown as Array<{ symbol: string }>
    return Object.freeze(rows.map((row) => normalizeMarketSymbol(row.symbol)))
  }

  listOutcomes(observationId?: number): readonly ResearchOutcome[] {
    const rows = observationId === undefined
      ? this.database.prepare('SELECT * FROM single_stock_research_outcomes ORDER BY observation_id, horizon').all()
      : this.database.prepare(`SELECT * FROM single_stock_research_outcomes
        WHERE observation_id = ? ORDER BY horizon`).all(observationId)
    return Object.freeze((rows as unknown as ResearchOutcomeRow[]).map(mapOutcome))
  }

  listOutcomesForObservationIds(ids: readonly number[]): readonly ResearchOutcome[] {
    if (ids.length === 0) return Object.freeze([])
    if (ids.length > 10_000) throw new Error('一次最多读取 10000 个观察结果')
    ids.forEach((id) => validatePositiveInteger(id, 'observationId'))
    const uniqueIds = [...new Set(ids)]
    const placeholders = uniqueIds.map(() => '?').join(', ')
    const raw: unknown = this.database.prepare(`SELECT * FROM single_stock_research_outcomes
      WHERE observation_id IN (${placeholders}) ORDER BY observation_id, horizon`).all(...uniqueIds)
    const rows = raw as ResearchOutcomeRow[]
    return Object.freeze(rows.map(mapOutcome))
  }
}

function mapRun(row: ResearchRunRow): ResearchRun {
  return Object.freeze({
    id: row.id, cycleKey: row.cycle_key, runDate: row.run_date, startedAt: row.started_at,
    completedAt: row.completed_at, status: row.status, errorMessage: row.error_message,
    observationsCreated: row.observations_created, outcomesResolved: row.outcomes_resolved,
    ruleVersion: row.rule_version, methodVersion: row.method_version,
    calendarVersion: row.calendar_version, inputWatermark: row.input_watermark,
  })
}

function mapObservation(row: ResearchObservationRow): ResearchObservation {
  return Object.freeze({
    id: row.id, runId: row.run_id, symbol: row.symbol, observedSessionDate: row.observed_session_date,
    observedAt: row.observed_at, marketDataAt: row.market_data_at, stockClose: row.stock_close,
    spyClose: row.spy_close, return20dPct: row.return_20d_pct, spyReturn20dPct: row.spy_return_20d_pct,
    relativeStrength20dPct: row.relative_strength_20d_pct, relativeVolume20d: row.relative_volume_20d,
    realizedVolatility20dPct: row.realized_volatility_20d_pct, regimeName: row.regime_name,
    regimeConfidence: row.regime_confidence, ruleVersion: row.rule_version,
    outcomeMethodVersion: row.outcome_method_version, ruleSnapshotJson: row.rule_snapshot_json,
    inputSnapshotJson: row.input_snapshot_json, snapshotSha256: row.snapshot_sha256,
  })
}

function mapOutcome(row: ResearchOutcomeRow): ResearchOutcome {
  return Object.freeze({
    observationId: row.observation_id, horizon: row.horizon, status: row.status,
    resolvedAt: row.resolved_at, resolvedSessionDate: row.resolved_session_date,
    stockClose: row.stock_close, spyClose: row.spy_close, stockReturnPct: row.stock_return_pct,
    spyReturnPct: row.spy_return_pct, excessReturnPct: row.excess_return_pct,
  })
}

function validateStartRun(input: StartResearchRunInput): void {
  if (!input.id.trim() || !input.cycleKey.trim() || !input.ruleVersion.trim() || !input.inputWatermark.trim()) {
    throw new Error('研究运行标识不能为空')
  }
  validateDate(input.runDate, 'runDate')
  validateTimestamp(input.startedAt, 'startedAt')
}

function validateObservation(input: AppendResearchObservationInput): AppendResearchObservationInput {
  const symbol = normalizeMarketSymbol(input.symbol)
  if (!symbol || !input.runId.trim() || !input.ruleVersion.trim()) throw new Error('观察标识不能为空')
  validateDate(input.observedSessionDate, 'observedSessionDate')
  validateTimestamp(input.observedAt, 'observedAt')
  validateTimestamp(input.marketDataAt, 'marketDataAt')
  validatePositiveFinite(input.stockClose, 'stockClose')
  validatePositiveFinite(input.spyClose, 'spyClose')
  validateFinite(input.return20dPct, 'return20dPct')
  validateFinite(input.spyReturn20dPct, 'spyReturn20dPct')
  validateFinite(input.relativeStrength20dPct, 'relativeStrength20dPct')
  validatePositiveFinite(input.relativeVolume20d, 'relativeVolume20d')
  if (!Number.isFinite(input.realizedVolatility20dPct) || input.realizedVolatility20dPct < 0) {
    throw new Error('realizedVolatility20dPct 必须为非负有限数')
  }
  parseJson(input.ruleSnapshotJson, 'ruleSnapshotJson')
  parseJson(input.inputSnapshotJson, 'inputSnapshotJson')
  if (!/^[a-f0-9]{64}$/.test(input.snapshotSha256)) throw new Error('snapshotSha256 必须为 64 位十六进制')
  return Object.freeze({ ...input, symbol })
}

function validateResolution(input: ResolveResearchOutcomeInput): void {
  if (!Number.isInteger(input.observationId) || input.observationId <= 0) throw new Error('observationId 无效')
  if (input.horizon !== 5 && input.horizon !== 20) throw new Error('horizon 只能是 5 或 20')
  validateDate(input.targetSessionDate, 'targetSessionDate')
  validateTimestamp(input.resolvedAt, 'resolvedAt')
  validatePositiveFinite(input.stockClose, 'stockClose')
  validatePositiveFinite(input.spyClose, 'spyClose')
  validateFinite(input.stockReturnPct, 'stockReturnPct')
  validateFinite(input.spyReturnPct, 'spyReturnPct')
  validateFinite(input.excessReturnPct, 'excessReturnPct')
}

function validateDate(value: string, name: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
    throw new Error(`${name} 必须为有效日期`)
  }
}

function validateTimestamp(value: string, name: string): void {
  if (Number.isNaN(Date.parse(value))) throw new Error(`${name} 必须为有效时间`)
}

function validateFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new Error(`${name} 必须为有限数`)
}

function validatePositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} 必须为正有限数`)
}

function validateNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} 必须为非负整数`)
}

function validatePositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} 必须为正整数`)
}

function parseJson(value: string, name: string): void {
  try {
    JSON.parse(value)
  } catch {
    throw new Error(`${name} 必须为有效 JSON`)
  }
}
