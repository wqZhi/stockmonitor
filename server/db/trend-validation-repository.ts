import type { DatabaseSync } from 'node:sqlite'

import { normalizeMarketSymbol } from '../../src/types.ts'

export type TrendValidationRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED'
export type TrendBaseline = 'CLOSE_ABOVE_SMA20' | 'POSITIVE_RS20_VS_SPY'
export type TrendValidationHorizon = '5D' | '20D' | '60D'
export type TrendBaselineOutcomeStatus = 'PENDING' | 'RESOLVED'
export type TrendValidationReportStatus = 'READY' | 'INSUFFICIENT_SAMPLE' | 'DEGRADED'

export interface TrendValidationRun {
  readonly id: string
  readonly replayKey: string
  readonly cohortVersion: string
  readonly universeVersionId: string
  readonly startSessionDate: string
  readonly endSessionDate: string
  readonly startedAt: string
  readonly completedAt: string | null
  readonly status: TrendValidationRunStatus
  readonly errorMessage: string | null
  readonly sessionsRequested: number
  readonly sessionsCompleted: number
  readonly ruleVersion: string
  readonly baselineVersion: string
  readonly outcomeMethodVersion: string
  readonly calendarVersion: string
  readonly configJson: string
  readonly configSha256: string
  readonly inputWatermark: string
}

export interface ClaimTrendValidationRunInput {
  readonly id: string
  readonly replayKey: string
  readonly cohortVersion: string
  readonly universeVersionId: string
  readonly startSessionDate: string
  readonly endSessionDate: string
  readonly startedAt: string
  readonly sessionsRequested: number
  readonly ruleVersion: string
  readonly baselineVersion: string
  readonly outcomeMethodVersion: string
  readonly calendarVersion: string
  readonly configJson: string
  readonly configSha256: string
  readonly inputWatermark: string
}

export type TrendValidationRunClaim = Readonly<{
  state: 'CLAIMED' | 'ALREADY_RUNNING' | 'ALREADY_COMPLETED'
  run: TrendValidationRun
}>

export interface TrendBaselineEpisode {
  readonly id: string
  readonly episodeKey: string
  readonly validationRunId: string
  readonly cohortVersion: string
  readonly baseline: TrendBaseline
  readonly baselineVersion: string
  readonly symbol: string
  readonly openedSessionDate: string
  readonly openedAt: string
  readonly stockEntryClose: number
  readonly spyEntryClose: number
  readonly evidenceJson: string
  readonly snapshotSha256: string
}

export interface AppendTrendBaselineEpisodeInput extends TrendBaselineEpisode {}

export interface TrendBaselineOutcome {
  readonly episodeId: string
  readonly horizon: TrendValidationHorizon
  readonly status: TrendBaselineOutcomeStatus
  readonly resolvedAt: string | null
  readonly targetSessionDate: string | null
  readonly stockClose: number | null
  readonly spyClose: number | null
  readonly stockReturnPct: number | null
  readonly spyReturnPct: number | null
  readonly excessReturnPct: number | null
  readonly methodVersion: string
  readonly createdAt: string
}

export interface ResolveTrendBaselineOutcomeInput {
  readonly episodeId: string
  readonly horizon: TrendValidationHorizon
  readonly resolvedAt: string
  readonly targetSessionDate: string
  readonly stockClose: number
  readonly spyClose: number
  readonly stockReturnPct: number
  readonly spyReturnPct: number
  readonly excessReturnPct: number
}

export interface TrendValidationReportRecord {
  readonly id: string
  readonly reportKey: string
  readonly validationRunId: string
  readonly status: TrendValidationReportStatus
  readonly generatedAt: string
  readonly minimumSessions: number
  readonly observedSessions: number
  readonly reportJson: string
  readonly snapshotSha256: string
}

export interface AppendTrendValidationReportInput extends TrendValidationReportRecord {}

export interface TrendValidationRunBundle {
  readonly run: TrendValidationRun
  readonly episodes: readonly TrendBaselineEpisode[]
  readonly outcomes: readonly TrendBaselineOutcome[]
  readonly report: TrendValidationReportRecord | null
}

interface RunRow {
  id: string; replay_key: string; cohort_version: string; universe_version_id: string
  start_session_date: string; end_session_date: string; started_at: string; completed_at: string | null
  status: TrendValidationRunStatus; error_message: string | null; sessions_requested: number
  sessions_completed: number; rule_version: string; baseline_version: string
  outcome_method_version: string; calendar_version: string; config_json: string
  config_sha256: string; input_watermark: string
}
interface EpisodeRow {
  id: string; episode_key: string; validation_run_id: string; cohort_version: string
  baseline: TrendBaseline; baseline_version: string; symbol: string; opened_session_date: string
  opened_at: string; stock_entry_close: number; spy_entry_close: number; evidence_json: string
  snapshot_sha256: string
}
interface OutcomeRow {
  episode_id: string; horizon: TrendValidationHorizon; status: TrendBaselineOutcomeStatus
  resolved_at: string | null; target_session_date: string | null; stock_close: number | null
  spy_close: number | null; stock_return_pct: number | null; spy_return_pct: number | null
  excess_return_pct: number | null; method_version: string; created_at: string
}
interface ReportRow {
  id: string; report_key: string; validation_run_id: string; status: TrendValidationReportStatus
  generated_at: string; minimum_sessions: number; observed_sessions: number; report_json: string
  snapshot_sha256: string
}

const HORIZONS: readonly TrendValidationHorizon[] = ['5D', '20D', '60D']
const BASELINES: readonly TrendBaseline[] = ['CLOSE_ABOVE_SMA20', 'POSITIVE_RS20_VS_SPY']
const REPORT_STATUSES: readonly TrendValidationReportStatus[] = ['READY', 'INSUFFICIENT_SAMPLE', 'DEGRADED']
const MAX_READ_LIMIT = 10_000
const MAX_BATCH_SIZE = 1_000
const MAX_BUNDLE_EPISODES = 50_000
const MAX_BUNDLE_OUTCOMES = MAX_BUNDLE_EPISODES * HORIZONS.length

export class SqliteTrendValidationRepository {
  constructor(private readonly database: DatabaseSync) {}

  claimRun(input: ClaimTrendValidationRunInput): TrendValidationRunClaim {
    validateRunInput(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.findRunByClaim(input)
      if (existing) assertRunClaimMatches(existing, input)
      if (existing?.status === 'COMPLETED') return this.commitClaim('ALREADY_COMPLETED', existing)
      if (existing?.status === 'RUNNING') return this.commitClaim('ALREADY_RUNNING', existing)
      if (existing?.status === 'FAILED') {
        const result = this.database.prepare(`UPDATE trend_validation_runs SET
          started_at = ?, completed_at = NULL, status = 'RUNNING', error_message = NULL,
          sessions_completed = 0 WHERE id = ? AND status = 'FAILED'`).run(input.startedAt, existing.id)
        if (result.changes !== 1) throw new Error('趋势验证运行重试失败')
        return this.commitClaim('CLAIMED', this.findRun(existing.id) as TrendValidationRun)
      }
      this.database.prepare(`INSERT INTO trend_validation_runs (
        id, replay_key, cohort_version, universe_version_id, start_session_date, end_session_date,
        started_at, status, sessions_requested, sessions_completed, rule_version, baseline_version,
        outcome_method_version, calendar_version, config_json, config_sha256, input_watermark
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'RUNNING', ?, 0, ?, ?, ?, ?, ?, ?, ?)`).run(
        input.id, input.replayKey, input.cohortVersion, input.universeVersionId,
        input.startSessionDate, input.endSessionDate, input.startedAt, input.sessionsRequested,
        input.ruleVersion, input.baselineVersion, input.outcomeMethodVersion, input.calendarVersion,
        input.configJson, input.configSha256, input.inputWatermark,
      )
      return this.commitClaim('CLAIMED', this.findRun(input.id) as TrendValidationRun)
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  completeRun(id: string, completedAt: string, sessionsCompleted: number): void {
    validateId(id, 'id')
    validateTimestamp(completedAt, 'completedAt')
    validateNonNegativeInteger(sessionsCompleted, 'sessionsCompleted')
    const result = this.database.prepare(`UPDATE trend_validation_runs SET status = 'COMPLETED',
      completed_at = ?, sessions_completed = ? WHERE id = ? AND status = 'RUNNING'
      AND sessions_requested = ?`).run(completedAt, sessionsCompleted, id, sessionsCompleted)
    if (result.changes !== 1) throw new Error('趋势验证运行不存在或已结束，或完成周期数不匹配')
  }

  failRun(id: string, failedAt: string, errorMessage: string): void {
    validateId(id, 'id')
    validateTimestamp(failedAt, 'failedAt')
    const message = errorMessage.trim()
    if (message.length < 1 || message.length > 500) throw new Error('errorMessage 必须为 1–500 个字符')
    const result = this.database.prepare(`UPDATE trend_validation_runs SET status = 'FAILED',
      completed_at = ?, error_message = ? WHERE id = ? AND status = 'RUNNING'`).run(failedAt, message, id)
    if (result.changes !== 1) throw new Error('趋势验证运行不存在或已结束')
  }

  findRun(id: string): TrendValidationRun | undefined {
    validateId(id, 'id')
    const row = this.database.prepare('SELECT * FROM trend_validation_runs WHERE id = ?').get(id) as unknown as RunRow | undefined
    return row ? mapRun(row) : undefined
  }

  listRuns(limit = 100): readonly TrendValidationRun[] {
    validateLimit(limit)
    const rows = this.database.prepare(`SELECT * FROM trend_validation_runs
      ORDER BY started_at DESC, id DESC LIMIT ?`).all(limit) as unknown as RunRow[]
    return Object.freeze(rows.map(mapRun))
  }

  appendBaselineEpisode(input: AppendTrendBaselineEpisodeInput): Readonly<{
    episode: TrendBaselineEpisode; inserted: boolean
  }> {
    const normalized = validateEpisodeInput(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.assertEpisodeMatchesRunningRun(normalized)
      const result = this.database.prepare(`INSERT OR IGNORE INTO trend_baseline_episodes (
        id, episode_key, validation_run_id, cohort_version, baseline, baseline_version, symbol,
        opened_session_date, opened_at, stock_entry_close, spy_entry_close, evidence_json, snapshot_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        normalized.id, normalized.episodeKey, normalized.validationRunId, normalized.cohortVersion,
        normalized.baseline, normalized.baselineVersion, normalized.symbol, normalized.openedSessionDate,
        normalized.openedAt, normalized.stockEntryClose, normalized.spyEntryClose,
        normalized.evidenceJson, normalized.snapshotSha256,
      )
      const row = this.database.prepare(`SELECT * FROM trend_baseline_episodes
        WHERE episode_key = ?`).get(normalized.episodeKey) as unknown as EpisodeRow | undefined
      if (!row) throw new Error('趋势基线周期写入失败')
      const saved = mapEpisode(row)
      for (const horizon of HORIZONS) {
        this.database.prepare(`INSERT OR IGNORE INTO trend_baseline_outcomes (
          episode_id, horizon, status, method_version, created_at
        ) SELECT ?, ?, 'PENDING', outcome_method_version, ? FROM trend_validation_runs
          WHERE id = ? AND status = 'RUNNING'`).run(saved.id, horizon, normalized.openedAt, saved.validationRunId)
      }
      const placeholderCount = Number(this.database.prepare(`SELECT COUNT(*) AS count
        FROM trend_baseline_outcomes WHERE episode_id = ?`).get(saved.id)?.count ?? 0)
      if (placeholderCount !== HORIZONS.length) throw new Error('趋势基线结果占位写入失败')
      this.database.exec('COMMIT')
      return Object.freeze({ episode: saved, inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  resolveOutcomeBatch(inputs: readonly ResolveTrendBaselineOutcomeInput[]): number {
    if (!Array.isArray(inputs)) throw new Error('outcomes 必须为数组')
    if (inputs.length > MAX_BATCH_SIZE) throw new Error(`outcomes 每批最多 ${MAX_BATCH_SIZE} 条`)
    inputs.forEach(validateResolutionInput)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      let resolved = 0
      const statement = this.database.prepare(`UPDATE trend_baseline_outcomes SET
        status = 'RESOLVED', resolved_at = ?, target_session_date = ?, stock_close = ?, spy_close = ?,
        stock_return_pct = ?, spy_return_pct = ?, excess_return_pct = ?
        WHERE episode_id = ? AND horizon = ? AND status = 'PENDING'`)
      for (const input of inputs) {
        resolved += Number(statement.run(
          input.resolvedAt, input.targetSessionDate, input.stockClose, input.spyClose,
          input.stockReturnPct, input.spyReturnPct, input.excessReturnPct,
          input.episodeId, input.horizon,
        ).changes)
      }
      this.database.exec('COMMIT')
      return resolved
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listBaselineEpisodes(filters: Readonly<{
    validationRunId?: string; symbol?: string; baseline?: TrendBaseline; limit?: number
  }> = {}): readonly TrendBaselineEpisode[] {
    const clauses: string[] = []
    const parameters: Array<string | number> = []
    if (filters.validationRunId) {
      validateId(filters.validationRunId, 'validationRunId')
      clauses.push('validation_run_id = ?')
      parameters.push(filters.validationRunId)
    }
    if (filters.symbol) {
      clauses.push('symbol = ?')
      parameters.push(normalizeSymbol(filters.symbol))
    }
    if (filters.baseline) {
      validateEnum(filters.baseline, BASELINES, 'baseline')
      clauses.push('baseline = ?')
      parameters.push(filters.baseline)
    }
    const limit = filters.limit ?? 1_000
    validateLimit(limit)
    parameters.push(limit)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.database.prepare(`SELECT * FROM trend_baseline_episodes ${where}
      ORDER BY opened_session_date ASC, baseline ASC, symbol ASC, id ASC LIMIT ?`)
      .all(...parameters) as unknown as EpisodeRow[]
    return Object.freeze(rows.map(mapEpisode))
  }

  listBaselineOutcomes(episodeId: string): readonly TrendBaselineOutcome[] {
    validateId(episodeId, 'episodeId')
    const rows = this.database.prepare(`SELECT * FROM trend_baseline_outcomes WHERE episode_id = ?
      ORDER BY CASE horizon WHEN '5D' THEN 1 WHEN '20D' THEN 2 ELSE 3 END`).all(episodeId) as unknown as OutcomeRow[]
    return Object.freeze(rows.map(mapOutcome))
  }

  appendReport(input: AppendTrendValidationReportInput): Readonly<{
    report: TrendValidationReportRecord; inserted: boolean
  }> {
    validateReportInput(input)
    const result = this.database.prepare(`INSERT OR IGNORE INTO trend_validation_reports (
      id, report_key, validation_run_id, status, generated_at, minimum_sessions,
      observed_sessions, report_json, snapshot_sha256
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      input.id, input.reportKey, input.validationRunId, input.status, input.generatedAt,
      input.minimumSessions, input.observedSessions, input.reportJson, input.snapshotSha256,
    )
    const row = this.database.prepare(`SELECT * FROM trend_validation_reports WHERE report_key = ?`)
      .get(input.reportKey) as unknown as ReportRow | undefined
    if (!row) throw new Error('趋势验证报告写入失败')
    return Object.freeze({ report: mapReport(row), inserted: result.changes === 1 })
  }

  findReport(validationRunId: string): TrendValidationReportRecord | undefined {
    validateId(validationRunId, 'validationRunId')
    const row = this.database.prepare(`SELECT * FROM trend_validation_reports
      WHERE validation_run_id = ? ORDER BY generated_at DESC, id DESC LIMIT 1`)
      .get(validationRunId) as unknown as ReportRow | undefined
    return row ? mapReport(row) : undefined
  }

  readRunBundle(id: string): TrendValidationRunBundle | undefined {
    const run = this.findRun(id)
    if (!run) return undefined
    const episodeRows = this.database.prepare(`SELECT * FROM trend_baseline_episodes
      WHERE validation_run_id = ? ORDER BY opened_session_date ASC, baseline ASC, symbol ASC, id ASC
      LIMIT ?`).all(id, MAX_BUNDLE_EPISODES + 1) as unknown as EpisodeRow[]
    if (episodeRows.length > MAX_BUNDLE_EPISODES) throw new Error('趋势验证周期数量超过安全读取上限')
    const episodes = Object.freeze(episodeRows.map(mapEpisode))
    const rows = this.database.prepare(`SELECT outcome.* FROM trend_baseline_outcomes AS outcome
      INNER JOIN trend_baseline_episodes AS episode ON episode.id = outcome.episode_id
      WHERE episode.validation_run_id = ? ORDER BY episode.opened_session_date ASC,
      episode.id ASC, CASE outcome.horizon WHEN '5D' THEN 1 WHEN '20D' THEN 2 ELSE 3 END
      LIMIT ?`).all(id, MAX_BUNDLE_OUTCOMES + 1) as unknown as OutcomeRow[]
    if (rows.length > MAX_BUNDLE_OUTCOMES) throw new Error('趋势验证结果数量超过安全读取上限')
    return Object.freeze({
      run,
      episodes,
      outcomes: Object.freeze(rows.map(mapOutcome)),
      report: this.findReport(id) ?? null,
    })
  }

  private findRunByClaim(input: ClaimTrendValidationRunInput): TrendValidationRun | undefined {
    const row = this.database.prepare(`SELECT * FROM trend_validation_runs WHERE replay_key = ? OR (
      cohort_version = ? AND universe_version_id = ? AND start_session_date = ? AND end_session_date = ?
      AND rule_version = ? AND baseline_version = ? AND outcome_method_version = ?
    ) ORDER BY CASE WHEN replay_key = ? THEN 0 ELSE 1 END LIMIT 1`).get(
      input.replayKey, input.cohortVersion, input.universeVersionId, input.startSessionDate,
      input.endSessionDate, input.ruleVersion, input.baselineVersion, input.outcomeMethodVersion,
      input.replayKey,
    ) as unknown as RunRow | undefined
    return row ? mapRun(row) : undefined
  }

  private commitClaim(state: TrendValidationRunClaim['state'], run: TrendValidationRun): TrendValidationRunClaim {
    this.database.exec('COMMIT')
    return Object.freeze({ state, run })
  }

  private assertEpisodeMatchesRunningRun(input: TrendBaselineEpisode): void {
    const row = this.database.prepare(`SELECT id FROM trend_validation_runs WHERE id = ?
      AND status = 'RUNNING' AND cohort_version = ? AND baseline_version = ?
      AND ? BETWEEN start_session_date AND end_session_date`).get(
      input.validationRunId, input.cohortVersion, input.baselineVersion, input.openedSessionDate,
    )
    if (!row) throw new Error('趋势基线周期必须匹配 RUNNING validation run cohort')
  }
}

function mapRun(row: RunRow): TrendValidationRun {
  return Object.freeze({
    id: row.id, replayKey: row.replay_key, cohortVersion: row.cohort_version,
    universeVersionId: row.universe_version_id, startSessionDate: row.start_session_date,
    endSessionDate: row.end_session_date, startedAt: row.started_at, completedAt: row.completed_at,
    status: row.status, errorMessage: row.error_message, sessionsRequested: row.sessions_requested,
    sessionsCompleted: row.sessions_completed, ruleVersion: row.rule_version,
    baselineVersion: row.baseline_version, outcomeMethodVersion: row.outcome_method_version,
    calendarVersion: row.calendar_version, configJson: row.config_json,
    configSha256: row.config_sha256, inputWatermark: row.input_watermark,
  })
}

function mapEpisode(row: EpisodeRow): TrendBaselineEpisode {
  return Object.freeze({
    id: row.id, episodeKey: row.episode_key, validationRunId: row.validation_run_id,
    cohortVersion: row.cohort_version, baseline: row.baseline, baselineVersion: row.baseline_version,
    symbol: row.symbol, openedSessionDate: row.opened_session_date, openedAt: row.opened_at,
    stockEntryClose: row.stock_entry_close, spyEntryClose: row.spy_entry_close,
    evidenceJson: row.evidence_json, snapshotSha256: row.snapshot_sha256,
  })
}

function mapOutcome(row: OutcomeRow): TrendBaselineOutcome {
  return Object.freeze({
    episodeId: row.episode_id, horizon: row.horizon, status: row.status,
    resolvedAt: row.resolved_at, targetSessionDate: row.target_session_date,
    stockClose: row.stock_close, spyClose: row.spy_close, stockReturnPct: row.stock_return_pct,
    spyReturnPct: row.spy_return_pct, excessReturnPct: row.excess_return_pct,
    methodVersion: row.method_version, createdAt: row.created_at,
  })
}

function mapReport(row: ReportRow): TrendValidationReportRecord {
  return Object.freeze({
    id: row.id, reportKey: row.report_key, validationRunId: row.validation_run_id,
    status: row.status, generatedAt: row.generated_at, minimumSessions: row.minimum_sessions,
    observedSessions: row.observed_sessions, reportJson: row.report_json,
    snapshotSha256: row.snapshot_sha256,
  })
}

function validateRunInput(input: ClaimTrendValidationRunInput): void {
  validateId(input.id, 'id')
  validateId(input.replayKey, 'replayKey', 300)
  validateId(input.cohortVersion, 'cohortVersion', 64)
  validateId(input.universeVersionId, 'universeVersionId')
  validateDate(input.startSessionDate, 'startSessionDate')
  validateDate(input.endSessionDate, 'endSessionDate')
  if (input.startSessionDate > input.endSessionDate) throw new Error('验证起始日期不得晚于结束日期')
  validateTimestamp(input.startedAt, 'startedAt')
  validatePositiveInteger(input.sessionsRequested, 'sessionsRequested')
  validateId(input.ruleVersion, 'ruleVersion', 64)
  validateId(input.baselineVersion, 'baselineVersion', 64)
  validateId(input.outcomeMethodVersion, 'outcomeMethodVersion', 64)
  validateId(input.calendarVersion, 'calendarVersion', 64)
  validateJsonObject(input.configJson, 'configJson')
  validateSha(input.configSha256, 'configSha256')
  validateId(input.inputWatermark, 'inputWatermark', 300)
}

function assertRunClaimMatches(run: TrendValidationRun, input: ClaimTrendValidationRunInput): void {
  const matches = run.replayKey === input.replayKey && run.cohortVersion === input.cohortVersion
    && run.universeVersionId === input.universeVersionId && run.startSessionDate === input.startSessionDate
    && run.endSessionDate === input.endSessionDate && run.sessionsRequested === input.sessionsRequested
    && run.ruleVersion === input.ruleVersion && run.baselineVersion === input.baselineVersion
    && run.outcomeMethodVersion === input.outcomeMethodVersion && run.calendarVersion === input.calendarVersion
    && run.configJson === input.configJson && run.configSha256 === input.configSha256
    && run.inputWatermark === input.inputWatermark
  if (!matches) throw new Error('趋势验证运行 cohort 不一致')
}

function validateEpisodeInput(input: AppendTrendBaselineEpisodeInput): TrendBaselineEpisode {
  validateId(input.id, 'id')
  validateId(input.episodeKey, 'episodeKey', 300)
  validateId(input.validationRunId, 'validationRunId')
  validateId(input.cohortVersion, 'cohortVersion', 64)
  validateEnum(input.baseline, BASELINES, 'baseline')
  validateId(input.baselineVersion, 'baselineVersion', 64)
  const symbol = normalizeSymbol(input.symbol)
  validateDate(input.openedSessionDate, 'openedSessionDate')
  validateTimestamp(input.openedAt, 'openedAt')
  validatePositiveFinite(input.stockEntryClose, 'stockEntryClose')
  validatePositiveFinite(input.spyEntryClose, 'spyEntryClose')
  validateJsonObject(input.evidenceJson, 'evidenceJson')
  validateSha(input.snapshotSha256, 'snapshotSha256')
  return Object.freeze({ ...input, symbol })
}

function validateResolutionInput(input: ResolveTrendBaselineOutcomeInput): void {
  validateId(input.episodeId, 'episodeId')
  validateEnum(input.horizon, HORIZONS, 'horizon')
  validateTimestamp(input.resolvedAt, 'resolvedAt')
  validateDate(input.targetSessionDate, 'targetSessionDate')
  validatePositiveFinite(input.stockClose, 'stockClose')
  validatePositiveFinite(input.spyClose, 'spyClose')
  validateFinite(input.stockReturnPct, 'stockReturnPct')
  validateFinite(input.spyReturnPct, 'spyReturnPct')
  validateFinite(input.excessReturnPct, 'excessReturnPct')
}

function validateReportInput(input: AppendTrendValidationReportInput): void {
  validateId(input.id, 'id')
  validateId(input.reportKey, 'reportKey', 300)
  validateId(input.validationRunId, 'validationRunId')
  validateEnum(input.status, REPORT_STATUSES, 'status')
  validateTimestamp(input.generatedAt, 'generatedAt')
  validatePositiveInteger(input.minimumSessions, 'minimumSessions')
  validateNonNegativeInteger(input.observedSessions, 'observedSessions')
  validateJsonObject(input.reportJson, 'reportJson')
  validateSha(input.snapshotSha256, 'snapshotSha256')
}

function normalizeSymbol(value: string): string {
  const symbol = normalizeMarketSymbol(value)
  if (!symbol || symbol.length > 10 || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) throw new Error('symbol 格式无效')
  return symbol
}

function validateId(value: string, field: string, max = 128): void {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${field} 必须为 1–${max} 个安全字符`)
  }
}

function validateDate(value: string, field: string): void {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.valueOf())
    || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${field} 必须为有效 YYYY-MM-DD`)
  }
}

function validateTimestamp(value: string, field: string): void {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    || Number.isNaN(Date.parse(value))) throw new Error(`${field} 必须为有效 ISO UTC 时间`)
}

function validateSha(value: string, field: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error(`${field} 必须为 64 位小写 SHA-256`)
}

function validateJsonObject(value: string, field: string): void {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error()
  } catch {
    throw new Error(`${field} 必须为 JSON object`)
  }
}

function validatePositiveFinite(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${field} 必须为正数`)
}

function validateFinite(value: number, field: string): void {
  if (!Number.isFinite(value)) throw new Error(`${field} 必须为有限数字`)
}

function validatePositiveInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${field} 必须为正整数`)
}

function validateNonNegativeInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${field} 必须为非负整数`)
}

function validateLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READ_LIMIT) throw new Error(`limit 必须为 1–${MAX_READ_LIMIT}，最多 ${MAX_READ_LIMIT}`)
}

function validateEnum<T extends string>(value: T, allowed: readonly T[], field: string): void {
  if (!allowed.includes(value)) throw new Error(`${field} 值无效`)
}
