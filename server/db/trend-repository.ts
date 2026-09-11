import type { DatabaseSync } from 'node:sqlite'

import { normalizeMarketSymbol } from '../../src/types.ts'

export type TrendState = 'FORMING' | 'CONFIRMED' | 'EXTENDED' | 'FADED' | 'INVALIDATED'
export type TrendRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED'
export type TrendOutcomeHorizon = '5D' | '20D' | '60D'
export type TrendOutcomeStatus = 'PENDING' | 'RESOLVED'

export interface TrendUniverseVersion {
  readonly id: string
  readonly symbols: readonly string[]
  readonly benchmarkSymbol: string
  readonly sectorBenchmarkSymbol: string | null
  readonly configSha256: string
  readonly createdAt: string
}

export interface CreateTrendUniverseVersionInput {
  readonly id: string
  readonly symbols: readonly string[]
  readonly benchmarkSymbol: string
  readonly sectorBenchmarkSymbol?: string | null
  readonly configSha256: string
  readonly createdAt: string
}

export interface TrendRun {
  readonly id: string
  readonly cycleKey: string
  readonly sessionDate: string
  readonly universeVersionId: string
  readonly startedAt: string
  readonly completedAt: string | null
  readonly status: TrendRunStatus
  readonly errorMessage: string | null
  readonly observationsCreated: number
  readonly transitionsCreated: number
  readonly ruleVersion: string
  readonly ruleSnapshotJson: string
  readonly snapshotSha256: string
  readonly inputWatermark: string
}

export interface ClaimTrendRunInput {
  readonly id: string
  readonly cycleKey: string
  readonly sessionDate: string
  readonly universeVersionId: string
  readonly startedAt: string
  readonly ruleVersion: string
  readonly ruleSnapshotJson: string
  readonly snapshotSha256: string
  readonly inputWatermark: string
}

export type TrendRunClaim = Readonly<{
  state: 'CLAIMED' | 'ALREADY_RUNNING' | 'ALREADY_COMPLETED'
  run: TrendRun
}>

export interface AppendTrendObservationInput {
  readonly runId: string
  readonly symbol: string
  readonly sessionDate: string
  readonly observedAt: string
  readonly marketDataAt: string
  readonly state: TrendState
  readonly closePrice: number
  readonly evidenceJson: string
  readonly ruleVersion: string
  readonly snapshotSha256: string
}

export interface TrendObservation extends AppendTrendObservationInput {
  readonly id: number
}

export interface CreateTrendEpisodeInput {
  readonly id: string
  readonly symbol: string
  readonly ruleVersion: string
  readonly state: TrendState
  readonly openedSessionDate: string
  readonly openedAt: string
}

export interface TrendEpisode {
  readonly id: string
  readonly symbol: string
  readonly ruleVersion: string
  readonly state: TrendState
  readonly openedSessionDate: string
  readonly openedAt: string
  readonly updatedAt: string
  readonly closedAt: string | null
  readonly closeReason: 'FADED' | 'INVALIDATED' | null
}

export interface RecordTrendTransitionInput {
  readonly id: string
  readonly transitionKey: string
  readonly episodeId: string
  readonly observationId: number
  readonly fromState: TrendState | null
  readonly toState: TrendState
  readonly trigger: string
  readonly reason: string
  readonly recordedAt: string
  readonly ruleVersion: string
  readonly snapshotJson: string
  readonly snapshotSha256: string
}

export interface TrendStateChange extends RecordTrendTransitionInput {}

export interface TrendOutcome {
  readonly episodeId: string
  readonly horizon: TrendOutcomeHorizon
  readonly status: TrendOutcomeStatus
  readonly resolvedAt: string | null
  readonly targetSessionDate: string | null
  readonly stockReturnPct: number | null
  readonly spyReturnPct: number | null
  readonly excessReturnPct: number | null
  readonly methodVersion: string
  readonly createdAt: string
}

export interface ResolveTrendOutcomeInput {
  readonly episodeId: string
  readonly horizon: TrendOutcomeHorizon
  readonly resolvedAt: string
  readonly targetSessionDate: string
  readonly stockReturnPct: number
  readonly spyReturnPct: number
  readonly excessReturnPct: number
}

export interface PendingTrendOutcomeContext {
  readonly episodeId: string
  readonly symbol: string
  readonly openedSessionDate: string
  readonly horizon: TrendOutcomeHorizon
}

interface UniverseRow {
  id: string; symbols_json: string; benchmark_symbol: string; sector_benchmark_symbol: string | null
  config_sha256: string; created_at: string
}
interface RunRow {
  id: string; cycle_key: string; session_date: string; universe_version_id: string; started_at: string
  completed_at: string | null; status: TrendRunStatus; error_message: string | null
  observations_created: number; transitions_created: number; rule_version: string
  rule_snapshot_json: string; snapshot_sha256: string; input_watermark: string
}
interface ObservationRow {
  id: number; run_id: string; symbol: string; session_date: string; observed_at: string
  market_data_at: string; state: TrendState; close_price: number; evidence_json: string
  rule_version: string; snapshot_sha256: string
}
interface EpisodeRow {
  id: string; symbol: string; rule_version: string; state: TrendState; opened_session_date: string
  opened_at: string; updated_at: string; closed_at: string | null; close_reason: 'FADED' | 'INVALIDATED' | null
}
interface StateChangeRow {
  id: string; transition_key: string; episode_id: string; observation_id: number
  from_state: TrendState | null; to_state: TrendState; trigger: string; reason: string
  recorded_at: string; rule_version: string; snapshot_json: string; snapshot_sha256: string
}
interface OutcomeRow {
  episode_id: string; horizon: TrendOutcomeHorizon; status: TrendOutcomeStatus; resolved_at: string | null
  target_session_date: string | null; stock_return_pct: number | null; spy_return_pct: number | null
  excess_return_pct: number | null; method_version: string; created_at: string
}

const OUTCOME_METHOD_VERSION = 'close-to-close-adjusted-v1'
const OUTCOME_HORIZONS: readonly TrendOutcomeHorizon[] = ['5D', '20D', '60D']
const TREND_STATES: readonly TrendState[] = ['FORMING', 'CONFIRMED', 'EXTENDED', 'FADED', 'INVALIDATED']

export class SqliteTrendRepository {
  constructor(private readonly database: DatabaseSync) {}

  createUniverseVersion(input: CreateTrendUniverseVersionInput): Readonly<{
    universe: TrendUniverseVersion; inserted: boolean
  }> {
    const normalized = validateUniverse(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO trend_universe_versions (
        id, symbols_json, symbol_count, benchmark_symbol, sector_benchmark_symbol, config_sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        normalized.id, JSON.stringify(normalized.symbols), normalized.symbols.length,
        normalized.benchmarkSymbol, normalized.sectorBenchmarkSymbol, normalized.configSha256,
        normalized.createdAt,
      )
      const row = (this.database.prepare('SELECT * FROM trend_universe_versions WHERE id = ?').get(normalized.id)
        ?? this.database.prepare('SELECT * FROM trend_universe_versions WHERE config_sha256 = ?')
          .get(normalized.configSha256)) as unknown as UniverseRow | undefined
      if (!row) throw new Error('趋势标的池版本冲突')
      this.database.exec('COMMIT')
      return Object.freeze({ universe: mapUniverse(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  claimRun(input: ClaimTrendRunInput): TrendRunClaim {
    validateRunClaim(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.findRunByCohort(input) ?? this.findRunByCycle(input.cycleKey, input.ruleVersion)
      if (existing) assertClaimMatches(existing, input)
      if (existing?.status === 'COMPLETED') return this.commitClaim('ALREADY_COMPLETED', existing)
      if (existing?.status === 'RUNNING') return this.commitClaim('ALREADY_RUNNING', existing)
      if (existing?.status === 'FAILED') {
        this.database.prepare(`UPDATE trend_runs SET started_at = ?, completed_at = NULL,
          status = 'RUNNING', error_message = NULL, observations_created = 0,
          transitions_created = 0, rule_snapshot_json = ?, snapshot_sha256 = ?, input_watermark = ?
          WHERE id = ? AND status = 'FAILED'`).run(
          input.startedAt, input.ruleSnapshotJson, input.snapshotSha256, input.inputWatermark, existing.id,
        )
        return this.commitClaim('CLAIMED', this.findRun(existing.id) as TrendRun)
      }
      this.database.prepare(`INSERT INTO trend_runs (
        id, cycle_key, session_date, universe_version_id, started_at, status, rule_version,
        rule_snapshot_json, snapshot_sha256, input_watermark
      ) VALUES (?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?)`).run(
        input.id, input.cycleKey, input.sessionDate, input.universeVersionId, input.startedAt,
        input.ruleVersion, input.ruleSnapshotJson, input.snapshotSha256, input.inputWatermark,
      )
      return this.commitClaim('CLAIMED', this.findRun(input.id) as TrendRun)
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  completeRun(id: string, completedAt: string, observationsCreated: number, transitionsCreated: number): void {
    validateId(id, 'id')
    validateTimestamp(completedAt, 'completedAt')
    validateNonNegativeInteger(observationsCreated, 'observationsCreated')
    validateNonNegativeInteger(transitionsCreated, 'transitionsCreated')
    const result = this.database.prepare(`UPDATE trend_runs SET completed_at = ?, status = 'COMPLETED',
      observations_created = (SELECT COUNT(*) FROM trend_observations WHERE run_id = ?),
      transitions_created = (SELECT COUNT(*) FROM trend_state_changes AS change
        INNER JOIN trend_observations AS observation ON observation.id = change.observation_id
        WHERE observation.run_id = ?)
      WHERE id = ? AND status = 'RUNNING'`).run(
      completedAt, id, id, id,
    )
    if (result.changes !== 1) throw new Error('趋势运行不存在或已结束')
  }

  failRun(id: string, failedAt: string, errorMessage: string): void {
    validateId(id, 'id')
    validateTimestamp(failedAt, 'failedAt')
    if (!errorMessage.trim() || errorMessage.length > 300) throw new Error('errorMessage 必须为 1–300 个字符')
    const result = this.database.prepare(`UPDATE trend_runs SET completed_at = ?, status = 'FAILED',
      error_message = ? WHERE id = ? AND status = 'RUNNING'`).run(failedAt, errorMessage, id)
    if (result.changes !== 1) throw new Error('趋势运行不存在或已结束')
  }

  findRun(id: string): TrendRun | undefined {
    const row = this.database.prepare('SELECT * FROM trend_runs WHERE id = ?').get(id) as unknown as RunRow | undefined
    return row ? mapRun(row) : undefined
  }

  listRuns(limit = 100): readonly TrendRun[] {
    validateLimit(limit)
    const rows = this.database.prepare(`SELECT * FROM trend_runs
      ORDER BY session_date DESC, started_at DESC LIMIT ?`).all(limit) as unknown as RunRow[]
    return Object.freeze(rows.map(mapRun))
  }

  appendObservation(input: AppendTrendObservationInput): Readonly<{
    observation: TrendObservation; inserted: boolean
  }> {
    const normalized = validateObservation(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = this.database.prepare(`INSERT OR IGNORE INTO trend_observations (
        run_id, symbol, session_date, observed_at, market_data_at, state, close_price,
        evidence_json, rule_version, snapshot_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        normalized.runId, normalized.symbol, normalized.sessionDate, normalized.observedAt,
        normalized.marketDataAt, normalized.state, normalized.closePrice, normalized.evidenceJson,
        normalized.ruleVersion, normalized.snapshotSha256,
      )
      const row = this.database.prepare(`SELECT * FROM trend_observations
        WHERE run_id = ? AND symbol = ?`).get(
        normalized.runId, normalized.symbol,
      ) as unknown as ObservationRow | undefined
      if (!row) throw new Error('趋势观察写入失败')
      this.database.exec('COMMIT')
      return Object.freeze({ observation: mapObservation(row), inserted: result.changes === 1 })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listObservations(filters: Readonly<{ symbol?: string; ruleVersion?: string; limit?: number }> = {}): readonly TrendObservation[] {
    const clauses: string[] = []
    const parameters: Array<string | number> = []
    if (filters.symbol) {
      clauses.push('symbol = ?')
      parameters.push(normalizeTrendSymbol(filters.symbol))
    }
    if (filters.ruleVersion) {
      validateId(filters.ruleVersion, 'ruleVersion', 64)
      clauses.push('rule_version = ?')
      parameters.push(filters.ruleVersion)
    }
    const limit = filters.limit ?? 1_000
    validateLimit(limit)
    parameters.push(limit)
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.database.prepare(`SELECT * FROM trend_observations ${where}
      ORDER BY session_date DESC, id DESC LIMIT ?`).all(...parameters) as unknown as ObservationRow[]
    return Object.freeze(rows.map(mapObservation))
  }

  createEpisode(input: CreateTrendEpisodeInput): Readonly<{ episode: TrendEpisode; inserted: boolean }> {
    const normalized = validateEpisode(input)
    const result = this.database.prepare(`INSERT OR IGNORE INTO trend_episodes (
      id, symbol, rule_version, state, opened_session_date, opened_at, updated_at,
      closed_at, close_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      normalized.id, normalized.symbol, normalized.ruleVersion, normalized.state,
      normalized.openedSessionDate, normalized.openedAt, normalized.openedAt,
      isTerminal(normalized.state) ? normalized.openedAt : null,
      isTerminal(normalized.state) ? normalized.state : null,
    )
    const episode = this.findEpisode(normalized.id)
    if (!episode) throw new Error('已有未结束的趋势周期')
    return Object.freeze({ episode, inserted: result.changes === 1 })
  }

  findEpisode(id: string): TrendEpisode | undefined {
    const row = this.database.prepare('SELECT * FROM trend_episodes WHERE id = ?').get(id) as unknown as EpisodeRow | undefined
    return row ? mapEpisode(row) : undefined
  }

  findOpenEpisode(symbol: string, ruleVersion: string): TrendEpisode | undefined {
    const row = this.database.prepare(`SELECT * FROM trend_episodes WHERE symbol = ? AND rule_version = ?
      AND state NOT IN ('FADED', 'INVALIDATED') ORDER BY opened_at DESC LIMIT 1`).get(
      normalizeTrendSymbol(symbol), ruleVersion,
    ) as unknown as EpisodeRow | undefined
    return row ? mapEpisode(row) : undefined
  }

  listEpisodes(filters: Readonly<{ ruleVersion?: string; limit?: number }> = {}): readonly TrendEpisode[] {
    const clauses: string[] = []
    const parameters: Array<string | number> = []
    if (filters.ruleVersion) {
      validateId(filters.ruleVersion, 'ruleVersion', 64)
      clauses.push('rule_version = ?')
      parameters.push(filters.ruleVersion)
    }
    const limit = filters.limit ?? 10_000
    validateLimit(limit)
    parameters.push(limit)
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.database.prepare(`SELECT * FROM trend_episodes ${where}
      ORDER BY opened_session_date, id LIMIT ?`).all(...parameters) as unknown as EpisodeRow[]
    return Object.freeze(rows.map(mapEpisode))
  }

  recordTransition(input: RecordTrendTransitionInput): Readonly<{
    change: TrendStateChange; inserted: boolean; episode: TrendEpisode
  }> {
    validateTransition(input)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const duplicate = this.findStateChangeByKey(input.transitionKey)
      if (duplicate) {
        const episode = this.findEpisode(input.episodeId)
        if (!episode) throw new Error('趋势周期不存在')
        this.database.exec('COMMIT')
        return Object.freeze({ change: duplicate, inserted: false, episode })
      }
      const episode = this.findEpisode(input.episodeId)
      if (!episode) throw new Error('趋势周期不存在')
      if (episode.ruleVersion !== input.ruleVersion) throw new Error('趋势规则 cohort 不匹配')
      if (input.fromState === null) {
        if (episode.state !== input.toState) throw new Error('趋势周期初始状态不匹配')
      } else {
        if (episode.state !== input.fromState) throw new Error('趋势周期当前状态不匹配')
        validateTransitionPair(input.fromState, input.toState)
      }

      this.database.prepare(`INSERT INTO trend_state_changes (
        id, transition_key, episode_id, observation_id, from_state, to_state, trigger,
        reason, recorded_at, rule_version, snapshot_json, snapshot_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        input.id, input.transitionKey, input.episodeId, input.observationId, input.fromState,
        input.toState, input.trigger, input.reason, input.recordedAt, input.ruleVersion,
        input.snapshotJson, input.snapshotSha256,
      )
      if (input.fromState !== null) {
        const terminal = isTerminal(input.toState)
        const updated = this.database.prepare(`UPDATE trend_episodes SET state = ?, updated_at = ?,
          closed_at = ?, close_reason = ? WHERE id = ? AND state = ?`).run(
          input.toState, input.recordedAt, terminal ? input.recordedAt : null,
          terminal ? input.toState : null, input.episodeId, input.fromState,
        )
        if (updated.changes !== 1) throw new Error('趋势周期当前状态不匹配')
      }
      const change = this.findStateChangeByKey(input.transitionKey) as TrendStateChange
      const nextEpisode = this.findEpisode(input.episodeId) as TrendEpisode
      this.database.exec('COMMIT')
      return Object.freeze({ change, inserted: true, episode: nextEpisode })
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listStateChanges(episodeId: string): readonly TrendStateChange[] {
    validateId(episodeId, 'episodeId')
    const rows = this.database.prepare(`SELECT * FROM trend_state_changes WHERE episode_id = ?
      ORDER BY recorded_at, id`).all(episodeId) as unknown as StateChangeRow[]
    return Object.freeze(rows.map(mapStateChange))
  }

  createOutcomePlaceholders(episodeId: string, createdAt: string): number {
    validateId(episodeId, 'episodeId')
    validateTimestamp(createdAt, 'createdAt')
    const insert = this.database.prepare(`INSERT OR IGNORE INTO trend_outcomes (
      episode_id, horizon, status, method_version, created_at
    ) VALUES (?, ?, 'PENDING', ?, ?)`)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      let created = 0
      for (const horizon of OUTCOME_HORIZONS) {
        created += Number(insert.run(episodeId, horizon, OUTCOME_METHOD_VERSION, createdAt).changes)
      }
      this.database.exec('COMMIT')
      return created
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  resolveOutcome(input: ResolveTrendOutcomeInput): boolean {
    validateOutcomeResolution(input)
    const result = this.database.prepare(`UPDATE trend_outcomes SET status = 'RESOLVED',
      resolved_at = ?, target_session_date = ?, stock_return_pct = ?, spy_return_pct = ?,
      excess_return_pct = ? WHERE episode_id = ? AND horizon = ? AND status = 'PENDING'`).run(
      input.resolvedAt, input.targetSessionDate, input.stockReturnPct, input.spyReturnPct,
      input.excessReturnPct, input.episodeId, input.horizon,
    )
    return result.changes === 1
  }

  resolveOutcomeBatch(inputs: readonly ResolveTrendOutcomeInput[]): number {
    for (const input of inputs) validateOutcomeResolution(input)
    if (inputs.length === 0) return 0
    const update = this.database.prepare(`UPDATE trend_outcomes SET status = 'RESOLVED',
      resolved_at = ?, target_session_date = ?, stock_return_pct = ?, spy_return_pct = ?,
      excess_return_pct = ? WHERE episode_id = ? AND horizon = ? AND status = 'PENDING'`)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      let resolved = 0
      for (const input of inputs) {
        resolved += Number(update.run(
          input.resolvedAt, input.targetSessionDate, input.stockReturnPct, input.spyReturnPct,
          input.excessReturnPct, input.episodeId, input.horizon,
        ).changes)
      }
      this.database.exec('COMMIT')
      return resolved
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listPendingOutcomeContexts(limit = 1_000): readonly PendingTrendOutcomeContext[] {
    validateLimit(limit)
    const rows = this.database.prepare(`SELECT outcome.episode_id, episode.symbol,
        episode.opened_session_date, outcome.horizon
      FROM trend_outcomes AS outcome
      INNER JOIN trend_episodes AS episode ON episode.id = outcome.episode_id
      WHERE outcome.status = 'PENDING'
      ORDER BY outcome.episode_id, outcome.horizon
      LIMIT ?`).all(limit) as unknown as Array<{
        episode_id: string
        symbol: string
        opened_session_date: string
        horizon: TrendOutcomeHorizon
      }>
    return Object.freeze(rows.map((row) => Object.freeze({
      episodeId: row.episode_id,
      symbol: row.symbol,
      openedSessionDate: row.opened_session_date,
      horizon: row.horizon,
    })))
  }

  listOutcomes(episodeId?: string): readonly TrendOutcome[] {
    const rows = episodeId === undefined
      ? this.database.prepare('SELECT * FROM trend_outcomes ORDER BY episode_id, horizon').all()
      : this.database.prepare(`SELECT * FROM trend_outcomes WHERE episode_id = ?
        ORDER BY horizon`).all(episodeId)
    return Object.freeze((rows as unknown as OutcomeRow[]).map(mapOutcome))
  }

  private findRunByCohort(input: ClaimTrendRunInput): TrendRun | undefined {
    const row = this.database.prepare(`SELECT * FROM trend_runs WHERE session_date = ?
      AND universe_version_id = ? AND rule_version = ?`).get(
      input.sessionDate, input.universeVersionId, input.ruleVersion,
    ) as unknown as RunRow | undefined
    return row ? mapRun(row) : undefined
  }

  private findRunByCycle(cycleKey: string, ruleVersion: string): TrendRun | undefined {
    const row = this.database.prepare(`SELECT * FROM trend_runs
      WHERE cycle_key = ? AND rule_version = ?`).get(cycleKey, ruleVersion) as unknown as RunRow | undefined
    return row ? mapRun(row) : undefined
  }

  private commitClaim(state: TrendRunClaim['state'], run: TrendRun): TrendRunClaim {
    this.database.exec('COMMIT')
    return Object.freeze({ state, run })
  }

  private findStateChangeByKey(key: string): TrendStateChange | undefined {
    const row = this.database.prepare('SELECT * FROM trend_state_changes WHERE transition_key = ?')
      .get(key) as unknown as StateChangeRow | undefined
    return row ? mapStateChange(row) : undefined
  }
}

function mapUniverse(row: UniverseRow): TrendUniverseVersion {
  const symbols = Object.freeze(JSON.parse(row.symbols_json) as string[])
  return Object.freeze({
    id: row.id, symbols, benchmarkSymbol: row.benchmark_symbol,
    sectorBenchmarkSymbol: row.sector_benchmark_symbol, configSha256: row.config_sha256,
    createdAt: row.created_at,
  })
}

function mapRun(row: RunRow): TrendRun {
  return Object.freeze({
    id: row.id, cycleKey: row.cycle_key, sessionDate: row.session_date,
    universeVersionId: row.universe_version_id, startedAt: row.started_at,
    completedAt: row.completed_at, status: row.status, errorMessage: row.error_message,
    observationsCreated: row.observations_created, transitionsCreated: row.transitions_created,
    ruleVersion: row.rule_version, ruleSnapshotJson: row.rule_snapshot_json,
    snapshotSha256: row.snapshot_sha256, inputWatermark: row.input_watermark,
  })
}

function mapObservation(row: ObservationRow): TrendObservation {
  return Object.freeze({
    id: row.id, runId: row.run_id, symbol: row.symbol, sessionDate: row.session_date,
    observedAt: row.observed_at, marketDataAt: row.market_data_at, state: row.state,
    closePrice: row.close_price, evidenceJson: row.evidence_json, ruleVersion: row.rule_version,
    snapshotSha256: row.snapshot_sha256,
  })
}

function mapEpisode(row: EpisodeRow): TrendEpisode {
  return Object.freeze({
    id: row.id, symbol: row.symbol, ruleVersion: row.rule_version, state: row.state,
    openedSessionDate: row.opened_session_date, openedAt: row.opened_at, updatedAt: row.updated_at,
    closedAt: row.closed_at, closeReason: row.close_reason,
  })
}

function mapStateChange(row: StateChangeRow): TrendStateChange {
  return Object.freeze({
    id: row.id, transitionKey: row.transition_key, episodeId: row.episode_id,
    observationId: row.observation_id, fromState: row.from_state, toState: row.to_state,
    trigger: row.trigger, reason: row.reason, recordedAt: row.recorded_at,
    ruleVersion: row.rule_version, snapshotJson: row.snapshot_json, snapshotSha256: row.snapshot_sha256,
  })
}

function mapOutcome(row: OutcomeRow): TrendOutcome {
  return Object.freeze({
    episodeId: row.episode_id, horizon: row.horizon, status: row.status,
    resolvedAt: row.resolved_at, targetSessionDate: row.target_session_date,
    stockReturnPct: row.stock_return_pct, spyReturnPct: row.spy_return_pct,
    excessReturnPct: row.excess_return_pct, methodVersion: row.method_version,
    createdAt: row.created_at,
  })
}

function validateUniverse(input: CreateTrendUniverseVersionInput): Required<CreateTrendUniverseVersionInput> {
  validateId(input.id, 'id')
  if (input.symbols.length < 1 || input.symbols.length > 50) throw new Error('趋势标的池必须包含 1–50 个标的')
  const symbols = [...new Set(input.symbols.map(normalizeTrendSymbol))].sort()
  if (symbols.length !== input.symbols.length) throw new Error('趋势标的池不能包含重复标的')
  const benchmarkSymbol = normalizeTrendSymbol(input.benchmarkSymbol)
  const sectorBenchmarkSymbol = input.sectorBenchmarkSymbol
    ? normalizeTrendSymbol(input.sectorBenchmarkSymbol) : null
  validateHash(input.configSha256, 'configSha256')
  validateTimestamp(input.createdAt, 'createdAt')
  return Object.freeze({ ...input, symbols: Object.freeze(symbols), benchmarkSymbol, sectorBenchmarkSymbol })
}

function validateRunClaim(input: ClaimTrendRunInput): void {
  validateId(input.id, 'id')
  validateId(input.cycleKey, 'cycleKey', 200)
  validateId(input.universeVersionId, 'universeVersionId')
  validateId(input.ruleVersion, 'ruleVersion', 64)
  validateId(input.inputWatermark, 'inputWatermark', 200)
  validateDate(input.sessionDate, 'sessionDate')
  validateTimestamp(input.startedAt, 'startedAt')
  parseJson(input.ruleSnapshotJson, 'ruleSnapshotJson')
  validateHash(input.snapshotSha256, 'snapshotSha256')
}

function assertClaimMatches(existing: TrendRun, input: ClaimTrendRunInput): void {
  if (existing.cycleKey !== input.cycleKey || existing.sessionDate !== input.sessionDate
    || existing.universeVersionId !== input.universeVersionId || existing.ruleVersion !== input.ruleVersion
    || existing.ruleSnapshotJson !== input.ruleSnapshotJson || existing.snapshotSha256 !== input.snapshotSha256) {
    throw new Error('趋势运行幂等键对应的 cohort 不一致')
  }
}

function validateObservation(input: AppendTrendObservationInput): AppendTrendObservationInput {
  validateId(input.runId, 'runId')
  validateId(input.ruleVersion, 'ruleVersion', 64)
  validateDate(input.sessionDate, 'sessionDate')
  validateTimestamp(input.observedAt, 'observedAt')
  validateTimestamp(input.marketDataAt, 'marketDataAt')
  validateState(input.state)
  if (!Number.isFinite(input.closePrice) || input.closePrice <= 0) throw new Error('closePrice 必须为正有限数')
  const parsed = parseJson(input.evidenceJson, 'evidenceJson')
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('evidenceJson 必须为 JSON 对象')
  validateHash(input.snapshotSha256, 'snapshotSha256')
  return Object.freeze({ ...input, symbol: normalizeTrendSymbol(input.symbol) })
}

function validateEpisode(input: CreateTrendEpisodeInput): CreateTrendEpisodeInput {
  validateId(input.id, 'id')
  validateId(input.ruleVersion, 'ruleVersion', 64)
  validateState(input.state)
  validateDate(input.openedSessionDate, 'openedSessionDate')
  validateTimestamp(input.openedAt, 'openedAt')
  return Object.freeze({ ...input, symbol: normalizeTrendSymbol(input.symbol) })
}

function validateTransition(input: RecordTrendTransitionInput): void {
  validateId(input.id, 'id')
  validateId(input.transitionKey, 'transitionKey', 300)
  validateId(input.episodeId, 'episodeId')
  validateId(input.trigger, 'trigger', 100)
  validateId(input.reason, 'reason', 500)
  validateId(input.ruleVersion, 'ruleVersion', 64)
  if (!Number.isInteger(input.observationId) || input.observationId <= 0) throw new Error('observationId 必须为正整数')
  if (input.fromState !== null) validateState(input.fromState)
  validateState(input.toState)
  validateTimestamp(input.recordedAt, 'recordedAt')
  parseJson(input.snapshotJson, 'snapshotJson')
  validateHash(input.snapshotSha256, 'snapshotSha256')
}

function validateOutcomeResolution(input: ResolveTrendOutcomeInput): void {
  validateId(input.episodeId, 'episodeId')
  if (!OUTCOME_HORIZONS.includes(input.horizon)) throw new Error('horizon 无效')
  validateTimestamp(input.resolvedAt, 'resolvedAt')
  validateDate(input.targetSessionDate, 'targetSessionDate')
  for (const [name, value] of Object.entries({
    stockReturnPct: input.stockReturnPct,
    spyReturnPct: input.spyReturnPct,
    excessReturnPct: input.excessReturnPct,
  })) {
    if (!Number.isFinite(value)) throw new Error(`${name} 必须为有限数`)
  }
}

function validateState(value: string): asserts value is TrendState {
  if (!TREND_STATES.includes(value as TrendState)) throw new Error('趋势状态无效')
}

function normalizeTrendSymbol(value: string): string {
  const symbol = normalizeMarketSymbol(value)
  if (symbol.length > 10) throw new Error('趋势标的代码最多 10 个字符')
  return symbol
}

function isTerminal(state: TrendState): state is 'FADED' | 'INVALIDATED' {
  return state === 'FADED' || state === 'INVALIDATED'
}

function validateTransitionPair(fromState: TrendState, toState: TrendState): void {
  const allowed: Readonly<Record<Exclude<TrendState, 'FADED' | 'INVALIDATED'>, readonly TrendState[]>> = {
    FORMING: ['CONFIRMED', 'FADED', 'INVALIDATED'],
    CONFIRMED: ['EXTENDED', 'FADED', 'INVALIDATED'],
    EXTENDED: ['FADED', 'INVALIDATED'],
  }
  if (isTerminal(fromState) || !allowed[fromState].includes(toState)) {
    throw new Error(`非法趋势状态转换：${fromState} → ${toState}`)
  }
}

function validateId(value: string, name: string, maximum = 128): void {
  if (!value.trim() || value.length > maximum) throw new Error(`${name} 必须为 1–${maximum} 个字符`)
}

function validateDate(value: string, name: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
    throw new Error(`${name} 必须为有效日期`)
  }
}

function validateTimestamp(value: string, name: string): void {
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${name} 必须为 UTC 时间`)
  }
}

function validateHash(value: string, name: string): void {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error(`${name} 必须为 64 位十六进制`)
}

function validateNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} 必须为非负整数`)
}

function validateLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit 必须为正整数')
  if (limit > 10_000) throw new Error('一次最多读取 10000 条趋势记录')
}

function parseJson(value: string, name: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${name} 必须为有效 JSON`)
  }
}
