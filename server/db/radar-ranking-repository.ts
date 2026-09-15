import type { DatabaseSync } from 'node:sqlite'

import {
  RADAR_HORIZONS, RADAR_OUTCOME_METHOD_VERSION, type RadarHorizon,
} from '../radar/outcomes.ts'
import type { SettledOutcomeRow } from '../radar/scorecard.ts'
import type { RankExclusion, ScoredCandidate } from '../radar/ranker.ts'
import { requireIsoInstant, requireSessionDate, requireText } from './field-validators.ts'

export interface RadarRankingRunInput {
  readonly sessionDate: string
  readonly ruleVersion: string
  readonly rulesHash: string
  readonly universeSize: number
  readonly liquidSize: number
  readonly exclusionCounts: Readonly<Partial<Record<RankExclusion, number>>>
  readonly marketDataAt: string
  readonly completedAt: string
  readonly candidates: readonly (ScoredCandidate & {
    readonly closePrice: number
    readonly companyName?: string | null
  })[]
}

export interface RadarCandidateRow {
  readonly sessionDate: string
  readonly symbol: string
  readonly rank: number
  readonly score: number
  readonly momentum12_1: number
  readonly return63: number
  readonly annualVolatility: number
  readonly distanceToSma: number
  readonly returnExTopDays: number
  readonly advUsd: number
  readonly closePrice: number
  /** Issuer name as of that session; null for sessions recorded before it was stored. */
  readonly companyName: string | null
  /** Sessions since this symbol first appeared in any recorded ranking. */
  readonly sessionsOnList: number
  /** Rank on the previous recorded session, or null when it entered today. */
  readonly previousRank: number | null
}

export interface RadarRankingSnapshot {
  readonly sessionDate: string
  readonly ruleVersion: string
  readonly rulesHash: string
  readonly universeSize: number
  readonly liquidSize: number
  readonly scoredSize: number
  readonly exclusionCounts: Readonly<Partial<Record<RankExclusion, number>>>
  readonly marketDataAt: string
  readonly candidates: readonly RadarCandidateRow[]
}

/**
 * Writes one session's ranking.
 *
 * A session is written once. Re-running the same day after a partial provider outage
 * would otherwise produce a second, differently-ordered list for the same date, and the
 * rank-change readings derived from it would be meaningless.
 */
export function recordRankingRun(db: DatabaseSync, input: RadarRankingRunInput): boolean {
  const existing = db.prepare('SELECT 1 FROM radar_ranking_runs WHERE session_date = ?').get(input.sessionDate)
  if (existing) return false

  db.prepare(`
    INSERT INTO radar_ranking_runs (
      session_date, rule_version, rules_hash, universe_size, liquid_size, scored_size,
      exclusion_counts_json, market_data_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.sessionDate, input.ruleVersion, input.rulesHash, input.universeSize,
    input.liquidSize, input.candidates.length, JSON.stringify(input.exclusionCounts),
    input.marketDataAt, input.completedAt,
  )

  const insert = db.prepare(`
    INSERT INTO radar_rankings (
      session_date, symbol, rank, score, momentum_12_1, return_63, annual_volatility,
      distance_to_sma, return_ex_top_days, adv_usd, close_price, company_name
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  input.candidates.forEach((candidate, index) => {
    insert.run(
      input.sessionDate, candidate.symbol, index + 1, candidate.score, candidate.momentum12_1,
      candidate.return63, candidate.annualVolatility, candidate.distanceToSma,
      candidate.returnExTopDays, candidate.advUsd, candidate.closePrice,
      candidate.companyName ?? null,
    )
  })
  return true
}

/** The newest recorded session, or undefined when the ranking has never run. */
export function latestRankingSnapshot(db: DatabaseSync, limit = 25): RadarRankingSnapshot | undefined {
  const run = db.prepare(`
    SELECT session_date AS sessionDate, rule_version AS ruleVersion, rules_hash AS rulesHash,
      universe_size AS universeSize, liquid_size AS liquidSize, scored_size AS scoredSize,
      exclusion_counts_json AS exclusionCountsJson, market_data_at AS marketDataAt
    FROM radar_ranking_runs ORDER BY session_date DESC LIMIT 1
  `).get() as unknown as (Omit<RadarRankingSnapshot, 'exclusionCounts' | 'candidates'>
    & { readonly exclusionCountsJson: string }) | undefined
  if (!run) return undefined

  const previousDate = db.prepare(`
    SELECT session_date AS sessionDate FROM radar_ranking_runs
    WHERE session_date < ? ORDER BY session_date DESC LIMIT 1
  `).get(run.sessionDate) as unknown as { readonly sessionDate: string } | undefined

  const rows = db.prepare(`
    SELECT r.session_date AS sessionDate, r.symbol, r.rank, r.score,
      r.momentum_12_1 AS momentum12_1, r.return_63 AS return63,
      r.annual_volatility AS annualVolatility, r.distance_to_sma AS distanceToSma,
      r.return_ex_top_days AS returnExTopDays, r.adv_usd AS advUsd, r.close_price AS closePrice,
      r.company_name AS companyName,
      (SELECT count(*) FROM radar_ranking_runs runs
        WHERE runs.session_date >= (
          SELECT min(first.session_date) FROM radar_rankings first
          WHERE first.symbol = r.symbol
        )) AS sessionsOnList,
      (SELECT prev.rank FROM radar_rankings prev
        WHERE prev.symbol = r.symbol AND prev.session_date = ?) AS previousRank
    FROM radar_rankings r
    WHERE r.session_date = ?
    ORDER BY r.rank
    LIMIT ?
  `).all(previousDate?.sessionDate ?? '', run.sessionDate, limit) as unknown as readonly RadarCandidateRow[]

  const currentNames = symbolNames(db)
  return {
    sessionDate: run.sessionDate, ruleVersion: run.ruleVersion, rulesHash: run.rulesHash,
    universeSize: run.universeSize, liquidSize: run.liquidSize, scoredSize: run.scoredSize,
    exclusionCounts: JSON.parse(run.exclusionCountsJson) as Readonly<Partial<Record<RankExclusion, number>>>,
    marketDataAt: run.marketDataAt,
    // 场次名是当时的记录；缺失时退到当前查找表——已落库的行不可改写，否则名字永远是空的
    candidates: rows.map((row) => ({
      ...row,
      companyName: row.companyName ?? currentNames[row.symbol] ?? null,
    })),
  }
}

/** Sessions recorded so far; the forward sample that eventually retires UNVALIDATED. */
export function countRankingSessions(db: DatabaseSync): number {
  return Number((db.prepare('SELECT count(*) AS n FROM radar_ranking_runs').get() as { n: number }).n)
}

/**
 * Symbols hidden from the candidate list for this reader.
 *
 * Reversible by design — see the v25 migration. Hiding is a view concern only; the
 * symbol stays ranked and stays in the forward sample.
 */
export function listIgnoredSymbols(db: DatabaseSync): readonly string[] {
  return (db.prepare('SELECT symbol FROM radar_ignored_symbols ORDER BY symbol')
    .all() as unknown as readonly { readonly symbol: string }[]).map((row) => row.symbol)
}

export function ignoreSymbol(db: DatabaseSync, symbol: string, ignoredAt: string): void {
  db.prepare('INSERT OR REPLACE INTO radar_ignored_symbols (symbol, ignored_at) VALUES (?, ?)')
    .run(symbol.toUpperCase(), ignoredAt)
}

export function unignoreSymbol(db: DatabaseSync, symbol: string): void {
  db.prepare('DELETE FROM radar_ignored_symbols WHERE symbol = ?').run(symbol.toUpperCase())
}

// ---- 候选前向结果 ----

export interface PendingOutcomeRow {
  readonly sessionDate: string
  readonly symbol: string
  readonly horizon: RadarHorizon
  readonly rank: number
}

export interface SettleOutcomeInput {
  readonly sessionDate: string
  readonly symbol: string
  readonly horizon: RadarHorizon
  readonly settledAt: string
  readonly resolved?: Readonly<{
    targetSessionDate: string
    entryPrice: number
    exitPrice: number
    returnPct: number
    maxReturnPct: number
    minReturnPct: number
    spyReturnPct: number | null
    poolMedianReturnPct: number
  }>
  readonly unresolvableReason?: string
}

/**
 * Opens one PENDING row per candidate per horizon.
 *
 * Called with the whole scored set rather than the displayed top 25: the ordering can
 * only be judged against the pool it ordered, and that comparison needs the pool's
 * outcomes too.
 */
export function openCandidateOutcomes(
  db: DatabaseSync,
  sessionDate: string,
  candidates: readonly { readonly symbol: string; readonly rank: number }[],
  createdAt: string,
): number {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO radar_candidate_outcomes (
      session_date, symbol, horizon, rank, status, method_version, created_at
    ) VALUES (?, ?, ?, ?, 'PENDING', ?, ?)
  `)
  let opened = 0
  for (const candidate of candidates) {
    for (const horizon of RADAR_HORIZONS) {
      opened += Number(insert.run(
        requireSessionDate(sessionDate, 'sessionDate'), candidate.symbol.toUpperCase(),
        horizon, candidate.rank, RADAR_OUTCOME_METHOD_VERSION,
        requireIsoInstant(createdAt, 'createdAt'),
      ).changes)
    }
  }
  return opened
}

/**
 * Pending cohorts: one (session, horizon) group per entry, oldest first.
 *
 * Settlement happens per cohort, never per row. The pool median a candidate is measured
 * against is only knowable once every candidate from that session has resolved, and a
 * settled row is immutable — so the median has to be computed before the first write,
 * which means the whole cohort settles in one pass or waits for the next run.
 */
export function listPendingCohorts(db: DatabaseSync, limit = 40): readonly {
  readonly sessionDate: string; readonly horizon: RadarHorizon; readonly rows: number
}[] {
  return db.prepare(`
    SELECT session_date AS sessionDate, horizon, count(*) AS rows
    FROM radar_candidate_outcomes WHERE status = 'PENDING'
    GROUP BY session_date, horizon ORDER BY session_date, horizon LIMIT ?
  `).all(limit) as unknown as readonly { sessionDate: string; horizon: RadarHorizon; rows: number }[]
}

/** Pending rows whose horizon may have matured, oldest session first. */
export function listPendingOutcomes(
  db: DatabaseSync,
  cohort?: { readonly sessionDate: string; readonly horizon: RadarHorizon },
): readonly PendingOutcomeRow[] {
  if (cohort) {
    return db.prepare(`
      SELECT session_date AS sessionDate, symbol, horizon, rank
      FROM radar_candidate_outcomes
      WHERE status = 'PENDING' AND session_date = ? AND horizon = ?
      ORDER BY symbol
    `).all(cohort.sessionDate, cohort.horizon) as unknown as readonly PendingOutcomeRow[]
  }
  return db.prepare(`
    SELECT session_date AS sessionDate, symbol, horizon, rank
    FROM radar_candidate_outcomes WHERE status = 'PENDING'
    ORDER BY session_date, symbol, horizon
  `).all() as unknown as readonly PendingOutcomeRow[]
}

/** Settles one row, all columns together — pool baseline included, never backfilled. */
export function settleCandidateOutcome(db: DatabaseSync, input: SettleOutcomeInput): void {
  if (input.resolved && input.unresolvableReason) {
    throw new Error('an outcome is either resolved or unresolvable, never both')
  }
  if (!input.resolved && !input.unresolvableReason) {
    throw new Error('settling requires either resolved values or an unresolvable reason')
  }
  const resolvedAt = requireIsoInstant(input.settledAt, 'settledAt')
  if (input.resolved) {
    const r = input.resolved
    db.prepare(`
      UPDATE radar_candidate_outcomes
      SET status = 'RESOLVED', resolved_at = ?, target_session_date = ?, entry_price = ?,
        exit_price = ?, return_pct = ?, spy_return_pct = ?, max_return_pct = ?, min_return_pct = ?,
        pool_median_return_pct = ?, excess_vs_pool_pct = ?
      WHERE session_date = ? AND symbol = ? AND horizon = ? AND status = 'PENDING'
    `).run(
      resolvedAt, requireSessionDate(r.targetSessionDate, 'targetSessionDate'), r.entryPrice,
      r.exitPrice, r.returnPct, r.spyReturnPct, r.maxReturnPct, r.minReturnPct,
      r.poolMedianReturnPct, r.returnPct - r.poolMedianReturnPct,
      input.sessionDate, input.symbol.toUpperCase(), input.horizon,
    )
    return
  }
  db.prepare(`
    UPDATE radar_candidate_outcomes
    SET status = 'UNRESOLVABLE', resolved_at = ?, unresolvable_reason = ?
    WHERE session_date = ? AND symbol = ? AND horizon = ? AND status = 'PENDING'
  `).run(
    resolvedAt, requireText(input.unresolvableReason ?? '', 'unresolvableReason', 500),
    input.sessionDate, input.symbol.toUpperCase(), input.horizon,
  )
}


/**
 * Opens pendings for any recorded session that has none.
 *
 * Self-healing rather than a one-off backfill script: sessions recorded before outcome
 * tracking existed, or a run that crashed between writing the ranking and opening its
 * pendings, would otherwise be permanently unmeasurable. Every recorded session is a
 * real forward sample and there is no way to re-create one later — the ranking is only
 * knowable from the day it was computed.
 */
export function openMissingCandidateOutcomes(db: DatabaseSync, createdAt: string): number {
  const sessions = (db.prepare(`
    SELECT r.session_date AS sessionDate FROM radar_ranking_runs r
    WHERE NOT EXISTS (
      SELECT 1 FROM radar_candidate_outcomes o WHERE o.session_date = r.session_date
    )
    ORDER BY r.session_date
  `).all() as unknown as readonly { sessionDate: string }[]).map((row) => row.sessionDate)

  let opened = 0
  for (const sessionDate of sessions) {
    const candidates = db.prepare(`
      SELECT symbol, rank FROM radar_rankings WHERE session_date = ? ORDER BY rank
    `).all(sessionDate) as unknown as readonly { symbol: string; rank: number }[]
    opened += openCandidateOutcomes(db, sessionDate, candidates, createdAt)
  }
  return opened
}

/** Settled rows for the discovery scorecard, newest sessions first. */
export function listSettledOutcomes(db: DatabaseSync, limit = 200_000): readonly SettledOutcomeRow[] {
  return db.prepare(`
    SELECT session_date AS sessionDate, symbol, horizon, rank, return_pct AS returnPct,
      spy_return_pct AS spyReturnPct, pool_median_return_pct AS poolMedianReturnPct,
      max_return_pct AS maxReturnPct, min_return_pct AS minReturnPct
    FROM radar_candidate_outcomes WHERE status = 'RESOLVED'
    ORDER BY session_date DESC, horizon, rank LIMIT ?
  `).all(limit) as unknown as readonly SettledOutcomeRow[]
}

export function countOutcomesByStatus(db: DatabaseSync): Readonly<Record<string, number>> {
  const rows = db.prepare(`
    SELECT status, count(*) AS n FROM radar_candidate_outcomes GROUP BY status
  `).all() as unknown as readonly { status: string; n: number }[]
  return Object.fromEntries(rows.map((row) => [row.status, Number(row.n)]))
}

/**
 * Equal-weight return of one session's displayed list over a fixed horizon.
 *
 * This is the baseline a commitment is measured against: it answers "would buying the
 * whole list have done better than the one you picked", which is the only comparison
 * that separates the user's選択 from the list's own movement.
 */
export function listReturnForSession(
  db: DatabaseSync,
  sessionDate: string,
  horizon: RadarHorizon,
  rankLimit = 25,
): number | null {
  const row = db.prepare(`
    SELECT avg(return_pct) AS mean, count(*) AS n FROM radar_candidate_outcomes
    WHERE session_date = ? AND horizon = ? AND rank <= ? AND status = 'RESOLVED'
  `).get(sessionDate, horizon, rankLimit) as { mean: number | null; n: number }
  return Number(row.n) === 0 ? null : row.mean
}

export interface CandidateRankHistory {
  readonly sessionDate: string
  readonly rank: number
  readonly closePrice: number
}

/** Every session this symbol has appeared on, oldest first. Powers the sparkline. */
export function candidateHistory(
  db: DatabaseSync,
  symbol: string,
  limit = 120,
): readonly CandidateRankHistory[] {
  return db.prepare(`
    SELECT session_date AS sessionDate, rank, close_price AS closePrice
    FROM radar_rankings WHERE symbol = ?
    ORDER BY session_date DESC LIMIT ?
  `).all(symbol.toUpperCase(), limit).reverse() as unknown as readonly CandidateRankHistory[]
}

/** The latest recorded row for one symbol, with its rank-change context. */
export function candidateDetail(db: DatabaseSync, symbol: string): RadarCandidateRow | undefined {
  const snapshot = latestRankingSnapshot(db, 100_000)
  return snapshot?.candidates.find((candidate) => candidate.symbol === symbol.toUpperCase())
}

/**
 * Refreshes the symbol-name lookup.
 *
 * Overwrites by design — see the v29 migration. The point-in-time name stays frozen in
 * each ranking row; this is what the symbol is called now.
 */
export function upsertSymbolNames(
  db: DatabaseSync,
  names: readonly (readonly [string, string])[],
  updatedAt: string,
): number {
  const statement = db.prepare(`
    INSERT INTO radar_symbol_names (symbol, company_name, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET company_name = excluded.company_name,
      updated_at = excluded.updated_at
  `)
  let written = 0
  for (const [symbol, name] of names) {
    const trimmed = name.trim().slice(0, 200)
    if (trimmed.length === 0) continue
    statement.run(symbol.toUpperCase(), trimmed, requireIsoInstant(updatedAt, 'updatedAt'))
    written += 1
  }
  return written
}

export function symbolNames(db: DatabaseSync): Readonly<Record<string, string>> {
  const rows = db.prepare('SELECT symbol, company_name AS companyName FROM radar_symbol_names')
    .all() as unknown as readonly { symbol: string; companyName: string }[]
  return Object.fromEntries(rows.map((row) => [row.symbol, row.companyName]))
}
