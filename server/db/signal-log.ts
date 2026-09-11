import type { DatabaseSync } from 'node:sqlite'

import type { MarketBar } from '../providers/types.ts'
import { round } from '../market/metrics.ts'
import { getNyseSessionWindow } from '../market/nyse-calendar.ts'
import { firstRegularOpenAfter } from '../market/execution-time.ts'
import type { CoreAssetId, Direction, SectorVote, SignalStage } from '../../src/types.ts'

export const HORIZONS = ['1d', '3d', '5d'] as const
export type Horizon = (typeof HORIZONS)[number]
export const SIGNAL_EXECUTION_SLIPPAGE_BPS = 5
export const SIGNAL_OUTCOME_METHOD_VERSION = 'first-open-hilo-v2'
export const LEGACY_SIGNAL_OUTCOME_METHOD_VERSION = 'legacy-close-v0'
const MAX_CHART_SIGNALS = 5_000
const OUTCOME_QUERY_BATCH_SIZE = 500

const HORIZON_TRADING_DAYS: Record<Horizon, number> = { '1d': 1, '3d': 3, '5d': 5 }

export interface SignalOutcome {
  horizon: Horizon
  resolvedAt?: string
  executedAt?: string
  executionPrice?: number
  methodVersion?: string
  price?: number
  returnPct?: number
  mfePct?: number
  maePct?: number
}

export interface SignalLogEntry {
  id: number
  asset: CoreAssetId
  loggedAt: string
  marketDataAt: string
  marketSession: string
  direction: Direction
  stage: SignalStage
  buyEvidence: number
  sellEvidence: number
  price: number
  ruleVersion: string
  outcomes: Record<Horizon, SignalOutcome>
}

interface RecordSignalInput {
  asset: CoreAssetId
  loggedAt: string
  marketDataAt?: string
  marketSession: string
  direction: Direction
  stage: SignalStage
  buyEvidence: number
  sellEvidence: number
  price: number
  ruleVersion: string
  votes: readonly SectorVote[]
}

export interface PreviousSignalState {
  direction: Direction
  stage: SignalStage
  loggedAt: string
  marketDataAt?: string
  votes?: readonly SectorVote[]
}

export function getLatestSignalState(
  db: DatabaseSync,
  asset: CoreAssetId,
  ruleVersion?: string,
): PreviousSignalState | undefined {
  if (ruleVersion === undefined) {
    const row = db
      .prepare('SELECT direction, stage, logged_at as loggedAt, market_data_at as marketDataAt, votes_json as votesJson FROM signals WHERE asset = ? ORDER BY id DESC LIMIT 1')
      .get(asset) as PreviousSignalRow | undefined
    return parsePreviousSignalState(row)
  }
  return parsePreviousSignalState(db
    .prepare(`
      SELECT direction, stage, logged_at as loggedAt, market_data_at as marketDataAt, votes_json as votesJson
      FROM signals
      WHERE asset = ? AND rule_version = ?
      ORDER BY id DESC LIMIT 1
    `)
    .get(asset, ruleVersion) as PreviousSignalRow | undefined)
}

interface PreviousSignalRow {
  direction: Direction
  stage: SignalStage
  loggedAt: string
  marketDataAt?: string | null
  votesJson?: string | null
}

function parsePreviousSignalState(row: PreviousSignalRow | undefined): PreviousSignalState | undefined {
  if (!row) return undefined
  let votes: readonly SectorVote[] | undefined
  if (row.votesJson) {
    try {
      const parsed = JSON.parse(row.votesJson) as unknown
      if (Array.isArray(parsed)) votes = parsed as readonly SectorVote[]
    } catch {
      votes = undefined
    }
  }
  return {
    direction: row.direction,
    stage: row.stage,
    loggedAt: row.loggedAt,
    marketDataAt: row.marketDataAt ?? undefined,
    votes,
  }
}

/**
 * Counts independent confirmed episodes whose 5d outcome was resolved by the current
 * executable-price method. UI maturity thresholds must not count SETUP→CONFIRMED rows,
 * duplicate transitions, unresolved episodes, or legacy outcome methods as extra samples.
 */
export function countActionableSignals(db: DatabaseSync, asset: CoreAssetId, ruleVersion: string): number {
  const rows = db
    .prepare(`
      SELECT s.id, s.direction, s.stage, so.resolved_at as resolvedAt,
        so.return_pct as returnPct, so.method_version as methodVersion
      FROM signals s
      LEFT JOIN signal_outcomes so ON so.signal_id = s.id AND so.horizon = '5d'
      WHERE s.asset = ? AND s.rule_version = ?
      ORDER BY s.id ASC
    `)
    .all(asset, ruleVersion) as unknown as Array<{
      id: number
      direction: Direction
      stage: SignalStage
      resolvedAt: string | null
      returnPct: number | null
      methodVersion?: string | null
    }>
  let activeDirection: Direction | undefined
  let count = 0
  for (const row of rows) {
    if (activeDirection !== undefined && row.direction !== activeDirection) activeDirection = undefined
    if (row.stage === 'INVALIDATED') {
      activeDirection = undefined
      continue
    }
    if (row.stage !== 'CONFIRMED' || activeDirection !== undefined) continue
    activeDirection = row.direction
    if (row.methodVersion === SIGNAL_OUTCOME_METHOD_VERSION
      && row.resolvedAt !== null
      && row.returnPct !== null
      && Number.isFinite(row.returnPct)) count += 1
  }
  return count
}

export function getRuleCohortStartedAt(db: DatabaseSync, ruleVersion: string): string | undefined {
  const row = db.prepare('SELECT MIN(logged_at) as startedAt FROM signals WHERE rule_version = ?')
    .get(ruleVersion) as { startedAt: string | null }
  return row.startedAt ?? undefined
}

/**
 * Appends a new signal row only when direction or stage actually changed for this asset,
 * per the anti-flicker requirement: identical states must not be logged repeatedly.
 */
export function recordSignalTransition(db: DatabaseSync, input: RecordSignalInput): number | undefined {
  const latest = getLatestSignalState(db, input.asset, input.ruleVersion)

  if (latest && latest.direction === input.direction && latest.stage === input.stage) {
    return undefined
  }

  db.exec('SAVEPOINT record_signal_transition')
  try {
    const info = db.prepare(`
      INSERT INTO signals (asset, logged_at, market_data_at, market_session, direction, stage, buy_evidence, sell_evidence, price, rule_version, votes_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.asset,
      input.loggedAt,
      input.marketDataAt ?? input.loggedAt,
      input.marketSession,
      input.direction,
      input.stage,
      input.buyEvidence,
      input.sellEvidence,
      input.price,
      input.ruleVersion,
      JSON.stringify(input.votes),
    )

    const signalId = Number(info.lastInsertRowid)
    const insertOutcome = db.prepare(`
      INSERT INTO signal_outcomes (signal_id, horizon, method_version) VALUES (?, ?, ?)
    `)
    for (const horizon of HORIZONS) insertOutcome.run(signalId, horizon, SIGNAL_OUTCOME_METHOD_VERSION)
    db.exec('RELEASE SAVEPOINT record_signal_transition')
    return signalId
  } catch (error) {
    db.exec('ROLLBACK TO SAVEPOINT record_signal_transition')
    db.exec('RELEASE SAVEPOINT record_signal_transition')
    throw error
  }
}

interface PendingOutcomeRow {
  signalId: number
  horizon: Horizon
  asset: CoreAssetId
  loggedAt: string
  direction: Direction
}

/**
 * Resolves 1d/3d/5d from the first open after `loggedAt`, when the decision actually
 * became observable. `marketDataAt` is provenance only; using it as an execution
 * anchor could backfill a trade before a delayed decision existed (look-ahead bias).
 * Horizons are trading days, so weekends/holidays do not stall or skew a result.
 */
export function resolvePendingOutcomes(
  db: DatabaseSync,
  dailyBarsByAsset: Partial<Record<CoreAssetId, readonly MarketBar[]>>,
  now: Date,
  dataAvailableThrough: Date = now,
): void {
  const pending = db
    .prepare(`
      SELECT so.signal_id as signalId, so.horizon as horizon, s.asset as asset,
        s.logged_at as loggedAt, s.direction as direction
      FROM signal_outcomes so
      JOIN signals s ON s.id = so.signal_id
      WHERE so.resolved_at IS NULL AND so.method_version = ?
    `)
    .all(SIGNAL_OUTCOME_METHOD_VERSION) as unknown as PendingOutcomeRow[]

  if (pending.length === 0) return

  const update = db.prepare(`
    UPDATE signal_outcomes
    SET resolved_at = ?, executed_at = ?, execution_price = ?, price = ?, return_pct = ?, mfe_pct = ?, mae_pct = ?, method_version = ?,
      spy_execution_price = ?, spy_close = ?, spy_return_pct = ?, excess_return_pct = ?
    WHERE signal_id = ? AND horizon = ?
  `)

  for (const row of pending) {
    const executableSession = firstRegularOpenAfter(row.loggedAt)
    if (executableSession === undefined) continue
    const needed = HORIZON_TRADING_DAYS[row.horizon]
    const pathBars = selectPathBars(dailyBarsByAsset[row.asset] ?? [], executableSession.sessionDate, needed, dataAvailableThrough)
    if (pathBars === undefined) continue

    const executionPrice = executablePrice(pathBars[0].open, row.direction)
    const horizonClose = pathBars[needed - 1].close
    const returnPct = directionalReturnPct(executionPrice, horizonClose, row.direction)
    const favorablePrices = pathBars.map((bar) => row.direction === 'BUY' ? bar.high : bar.low)
    const adversePrices = pathBars.map((bar) => row.direction === 'BUY' ? bar.low : bar.high)
    const benchmark = resolveBenchmark(
      dailyBarsByAsset.SPY ?? [], executableSession.sessionDate, needed, dataAvailableThrough, returnPct,
    )

    update.run(
      now.toISOString(),
      executableSession.openAt,
      executionPrice,
      horizonClose,
      returnPct,
      Math.max(...favorablePrices.map((price) => directionalReturnPct(executionPrice, price, row.direction))),
      Math.min(...adversePrices.map((price) => directionalReturnPct(executionPrice, price, row.direction))),
      SIGNAL_OUTCOME_METHOD_VERSION,
      benchmark?.executionPrice ?? null,
      benchmark?.close ?? null,
      benchmark?.returnPct ?? null,
      benchmark?.excessReturnPct ?? null,
      row.signalId,
      row.horizon,
    )
  }
}

export interface BenchmarkBackfillSummary {
  readonly examined: number
  readonly filled: number
  readonly skipped: number
}

interface BackfillRow {
  signalId: number
  horizon: Horizon
  executedAt: string
  returnPct: number
}

/**
 * Adds the SPY benchmark to outcomes that were resolved before v20 existed.
 *
 * The window is anchored on the stored `executed_at` rather than recomputing it from
 * `logged_at`: the recorded execution is what the historical return was actually
 * measured from, so reusing it keeps a backfilled benchmark aligned with the number
 * it is compared against. Rows whose SPY window is unavailable stay NULL — a missing
 * benchmark is reported, never guessed.
 *
 * Only rows carrying the current method version are touched; legacy outcomes use a
 * different execution convention and must not be mixed into the same comparison.
 */
export function backfillOutcomeBenchmarks(
  db: DatabaseSync,
  dailyBarsByAsset: Partial<Record<CoreAssetId, readonly MarketBar[]>>,
  dataAvailableThrough: Date,
): BenchmarkBackfillSummary {
  const pending = db
    .prepare(`
      SELECT signal_id as signalId, horizon as horizon, executed_at as executedAt, return_pct as returnPct
      FROM signal_outcomes
      WHERE resolved_at IS NOT NULL AND return_pct IS NOT NULL AND executed_at IS NOT NULL
        AND spy_return_pct IS NULL AND method_version = ?
    `)
    .all(SIGNAL_OUTCOME_METHOD_VERSION) as unknown as BackfillRow[]

  const update = db.prepare(`
    UPDATE signal_outcomes
    SET spy_execution_price = ?, spy_close = ?, spy_return_pct = ?, excess_return_pct = ?
    WHERE signal_id = ? AND horizon = ?
  `)

  let filled = 0
  for (const row of pending) {
    const benchmark = resolveBenchmark(
      dailyBarsByAsset.SPY ?? [],
      nyDateString(row.executedAt),
      HORIZON_TRADING_DAYS[row.horizon],
      dataAvailableThrough,
      row.returnPct,
    )
    if (benchmark === undefined) continue
    update.run(
      benchmark.executionPrice, benchmark.close, benchmark.returnPct, benchmark.excessReturnPct,
      row.signalId, row.horizon,
    )
    filled += 1
  }
  return { examined: pending.length, filled, skipped: pending.length - filled }
}

/** Trading-day path starting at the first session the decision was executable in. */
function selectPathBars(
  bars: readonly MarketBar[],
  fromSessionDate: string,
  needed: number,
  dataAvailableThrough: Date,
): readonly MarketBar[] | undefined {
  const laterBars = bars.filter((bar) => {
    const barDay = nyDateString(bar.timestamp)
    const session = getNyseSessionWindow(barDay)
    return barDay >= fromSessionDate
      && session !== undefined
      && new Date(session.closeAt).getTime() <= dataAvailableThrough.getTime()
  })
  return laterBars.length < needed ? undefined : laterBars.slice(0, needed)
}

export interface OutcomeBenchmark {
  readonly executionPrice: number
  readonly close: number
  readonly returnPct: number
  readonly excessReturnPct: number
}

/**
 * Passive long SPY over the identical execution window — "what if I had done nothing".
 *
 * Deliberately unlike the signal's own execution: no slippage and no direction
 * inversion. A SELL signal is still compared against holding SPY, because the
 * question is whether acting on the signal beat not acting, not whether the short
 * leg was internally consistent. Omitting slippage slightly favours the benchmark,
 * which is the conservative direction when judging our own rules.
 *
 * Returns undefined when SPY lacks bars covering the window; callers must then write
 * all benchmark columns as NULL (the v20 trigger rejects a partial benchmark).
 */
function resolveBenchmark(
  spyBars: readonly MarketBar[],
  fromSessionDate: string,
  needed: number,
  dataAvailableThrough: Date,
  signalReturnPct: number,
): OutcomeBenchmark | undefined {
  const path = selectPathBars(spyBars, fromSessionDate, needed, dataAvailableThrough)
  if (path === undefined) return undefined
  const executionPrice = round(path[0].open, 4)
  const close = path[needed - 1].close
  if (!(executionPrice > 0) || !(close > 0)) return undefined
  const returnPct = round(((close / executionPrice) - 1) * 100)
  return { executionPrice, close, returnPct, excessReturnPct: round(signalReturnPct - returnPct) }
}

interface SignalRow {
  id: number
  asset: CoreAssetId
  logged_at: string
  market_data_at: string | null
  market_session: string
  direction: Direction
  stage: SignalStage
  buy_evidence: number
  sell_evidence: number
  price: number
  rule_version: string
}

interface OutcomeRow {
  signal_id: number
  horizon: Horizon
  resolved_at: string | null
  executed_at: string | null
  execution_price: number | null
  method_version: string | null
  price: number | null
  return_pct: number | null
  mfe_pct: number | null
  mae_pct: number | null
}

export function listSignalHistory(db: DatabaseSync, limit = 20): SignalLogEntry[] {
  const rows = db.prepare('SELECT * FROM signals ORDER BY id DESC LIMIT ?').all(limit) as unknown as SignalRow[]
  return hydrateSignalRows(db, rows)
}

/**
 * Returns the persisted buy-side decision transitions used by the price chart.
 * This is deliberately time-bounded rather than derived from the 20-row timeline,
 * so a busy signal history cannot silently remove older markers from the 6M view.
 */
export function listBuyChartSignals(db: DatabaseSync, sinceIso: string): SignalLogEntry[] {
  const since = new Date(sinceIso)
  if (Number.isNaN(since.getTime())) throw new Error('图表信号起始时间无效')

  const rows = db.prepare(`
    SELECT * FROM (
      SELECT * FROM signals
      WHERE logged_at >= ?
        AND direction = 'BUY'
        AND stage IN ('SETUP', 'CONFIRMED', 'INVALIDATED')
      ORDER BY logged_at DESC, id DESC
      LIMIT ?
    )
    ORDER BY logged_at ASC, id ASC
  `).all(since.toISOString(), MAX_CHART_SIGNALS) as unknown as SignalRow[]

  return hydrateSignalRows(db, rows)
}

function hydrateSignalRows(db: DatabaseSync, rows: readonly SignalRow[]): SignalLogEntry[] {
  if (rows.length === 0) return []

  const ids = rows.map((row) => row.id)
  const outcomeRows = Array.from({ length: Math.ceil(ids.length / OUTCOME_QUERY_BATCH_SIZE) }, (_, batchIndex) => {
    const batch = ids.slice(batchIndex * OUTCOME_QUERY_BATCH_SIZE, (batchIndex + 1) * OUTCOME_QUERY_BATCH_SIZE)
    const placeholders = batch.map(() => '?').join(',')
    return db.prepare(`SELECT * FROM signal_outcomes WHERE signal_id IN (${placeholders})`)
      .all(...batch) as unknown as OutcomeRow[]
  }).flat()

  const outcomesBySignal = new Map<number, Partial<Record<Horizon, SignalOutcome>>>()
  for (const row of outcomeRows) {
    const entry = outcomesBySignal.get(row.signal_id) ?? {}
    outcomesBySignal.set(row.signal_id, {
      ...entry,
      [row.horizon]: {
        horizon: row.horizon,
        resolvedAt: row.resolved_at ?? undefined,
        executedAt: row.executed_at ?? undefined,
        executionPrice: row.execution_price ?? undefined,
        methodVersion: row.method_version ?? undefined,
        price: row.price ?? undefined,
        returnPct: row.return_pct ?? undefined,
        mfePct: row.mfe_pct ?? undefined,
        maePct: row.mae_pct ?? undefined,
      },
    })
  }

  return rows.map((row) => {
    const outcomes = outcomesBySignal.get(row.id) ?? {}
    return {
      id: row.id,
      asset: row.asset,
      loggedAt: row.logged_at,
      marketDataAt: row.market_data_at ?? row.logged_at,
      marketSession: row.market_session,
      direction: row.direction,
      stage: row.stage,
      buyEvidence: row.buy_evidence,
      sellEvidence: row.sell_evidence,
      price: row.price,
      ruleVersion: row.rule_version,
      outcomes: {
        '1d': outcomes['1d'] ?? { horizon: '1d' },
        '3d': outcomes['3d'] ?? { horizon: '3d' },
        '5d': outcomes['5d'] ?? { horizon: '5d' },
      },
    }
  })
}

function nyDateString(timestamp: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(timestamp))
}

function executablePrice(open: number, direction: Direction): number {
  const multiplier = direction === 'BUY'
    ? 1 + SIGNAL_EXECUTION_SLIPPAGE_BPS / 10_000
    : 1 - SIGNAL_EXECUTION_SLIPPAGE_BPS / 10_000
  return round(open * multiplier, 4)
}

function directionalReturnPct(entryPrice: number, exitPrice: number, direction: Direction): number {
  const unsigned = ((exitPrice / entryPrice) - 1) * 100
  return round(direction === 'BUY' ? unsigned : -unsigned)
}
