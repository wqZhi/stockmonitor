import type { DatabaseSync } from 'node:sqlite'

import type { RankExclusion, ScoredCandidate } from '../radar/ranker.ts'

export interface RadarRankingRunInput {
  readonly sessionDate: string
  readonly ruleVersion: string
  readonly rulesHash: string
  readonly universeSize: number
  readonly liquidSize: number
  readonly exclusionCounts: Readonly<Partial<Record<RankExclusion, number>>>
  readonly marketDataAt: string
  readonly completedAt: string
  readonly candidates: readonly (ScoredCandidate & { readonly closePrice: number })[]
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
      distance_to_sma, return_ex_top_days, adv_usd, close_price
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  input.candidates.forEach((candidate, index) => {
    insert.run(
      input.sessionDate, candidate.symbol, index + 1, candidate.score, candidate.momentum12_1,
      candidate.return63, candidate.annualVolatility, candidate.distanceToSma,
      candidate.returnExTopDays, candidate.advUsd, candidate.closePrice,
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

  return {
    sessionDate: run.sessionDate, ruleVersion: run.ruleVersion, rulesHash: run.rulesHash,
    universeSize: run.universeSize, liquidSize: run.liquidSize, scoredSize: run.scoredSize,
    exclusionCounts: JSON.parse(run.exclusionCountsJson) as Readonly<Partial<Record<RankExclusion, number>>>,
    marketDataAt: run.marketDataAt,
    candidates: rows,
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
