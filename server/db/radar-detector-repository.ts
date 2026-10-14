import type { DatabaseSync } from 'node:sqlite'

import { requireIsoInstant, requireSessionDate, requireText } from './field-validators.ts'

/**
 * Reads and writes the rule-version-keyed ranking tables.
 *
 * `rank-v1` is not here — it stays on the single-detector tables it was built on, because
 * its rows are append-only and copying them would create two sources of truth for the same
 * sessions. See the v31 migration for why that seam is bounded to exactly one detector.
 *
 * Readings are stored as an opaque object per row. Giving each factor a column would make
 * the table the union of every detector's factors, and each new detector would widen it
 * for all of them.
 */
export interface DetectorRunInput {
  readonly ruleVersion: string
  readonly sessionDate: string
  readonly rulesHash: string
  readonly universeSize: number
  readonly liquidSize: number
  readonly exclusionCounts: Readonly<Record<string, number>>
  readonly marketDataAt: string
  readonly completedAt: string
  readonly candidates: readonly {
    readonly symbol: string
    readonly score: number
    readonly closePrice: number
    readonly companyName?: string | null
    readonly readings: Readonly<Record<string, number>>
  }[]
}

export interface DetectorCandidateRow {
  readonly sessionDate: string
  readonly symbol: string
  readonly rank: number
  readonly score: number
  readonly closePrice: number
  readonly companyName: string | null
  readonly readings: Readonly<Record<string, number>>
  readonly sessionsOnList: number
  readonly previousRank: number | null
}

export interface DetectorSnapshot {
  readonly ruleVersion: string
  readonly sessionDate: string
  readonly rulesHash: string
  readonly universeSize: number
  readonly liquidSize: number
  readonly scoredSize: number
  readonly exclusionCounts: Readonly<Record<string, number>>
  readonly marketDataAt: string
  readonly candidates: readonly DetectorCandidateRow[]
}

/** One list per rule version per session; a rerun the same day does not write a second. */
export function recordDetectorRun(db: DatabaseSync, input: DetectorRunInput): boolean {
  const existing = db.prepare(`
    SELECT 1 FROM radar_detector_runs WHERE rule_version = ? AND session_date = ?
  `).get(input.ruleVersion, input.sessionDate)
  if (existing) return false

  db.prepare(`
    INSERT INTO radar_detector_runs (
      rule_version, session_date, rules_hash, universe_size, liquid_size, scored_size,
      exclusion_counts_json, market_data_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    requireText(input.ruleVersion, 'ruleVersion', 64),
    requireSessionDate(input.sessionDate, 'sessionDate'), input.rulesHash,
    input.universeSize, input.liquidSize, input.candidates.length,
    JSON.stringify(input.exclusionCounts), requireIsoInstant(input.marketDataAt, 'marketDataAt'),
    requireIsoInstant(input.completedAt, 'completedAt'),
  )

  const insert = db.prepare(`
    INSERT INTO radar_detector_rankings (
      rule_version, session_date, symbol, rank, score, close_price, company_name, readings_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  input.candidates.forEach((candidate, index) => {
    insert.run(
      input.ruleVersion, input.sessionDate, candidate.symbol.toUpperCase(), index + 1,
      candidate.score, candidate.closePrice, candidate.companyName ?? null,
      JSON.stringify(candidate.readings),
    )
  })
  return true
}

export function latestDetectorSnapshot(
  db: DatabaseSync,
  ruleVersion: string,
  limit = 25,
): DetectorSnapshot | undefined {
  const run = db.prepare(`
    SELECT rule_version AS ruleVersion, session_date AS sessionDate, rules_hash AS rulesHash,
      universe_size AS universeSize, liquid_size AS liquidSize, scored_size AS scoredSize,
      exclusion_counts_json AS exclusionCountsJson, market_data_at AS marketDataAt
    FROM radar_detector_runs WHERE rule_version = ?
    ORDER BY session_date DESC LIMIT 1
  `).get(ruleVersion) as unknown as (Omit<DetectorSnapshot, 'exclusionCounts' | 'candidates'>
    & { readonly exclusionCountsJson: string }) | undefined
  if (!run) return undefined

  const previous = db.prepare(`
    SELECT session_date AS sessionDate FROM radar_detector_runs
    WHERE rule_version = ? AND session_date < ? ORDER BY session_date DESC LIMIT 1
  `).get(ruleVersion, run.sessionDate) as unknown as { readonly sessionDate: string } | undefined

  const rows = db.prepare(`
    SELECT r.session_date AS sessionDate, r.symbol, r.rank, r.score,
      r.close_price AS closePrice, r.company_name AS companyName, r.readings_json AS readingsJson,
      (SELECT count(*) FROM radar_detector_runs runs
        WHERE runs.rule_version = r.rule_version AND runs.session_date >= (
          SELECT min(first.session_date) FROM radar_detector_rankings first
          WHERE first.rule_version = r.rule_version AND first.symbol = r.symbol
        )) AS sessionsOnList,
      (SELECT prev.rank FROM radar_detector_rankings prev
        WHERE prev.rule_version = r.rule_version AND prev.symbol = r.symbol
          AND prev.session_date = ?) AS previousRank
    FROM radar_detector_rankings r
    WHERE r.rule_version = ? AND r.session_date = ?
    ORDER BY r.rank LIMIT ?
  `).all(previous?.sessionDate ?? '', ruleVersion, run.sessionDate, limit) as unknown as readonly
    (Omit<DetectorCandidateRow, 'readings'> & { readonly readingsJson: string })[]

  const currentNames = db.prepare('SELECT symbol, company_name AS companyName FROM radar_symbol_names')
    .all() as unknown as readonly { symbol: string; companyName: string }[]
  const nameBySymbol = new Map(currentNames.map((row) => [row.symbol, row.companyName]))

  return {
    ruleVersion: run.ruleVersion, sessionDate: run.sessionDate, rulesHash: run.rulesHash,
    universeSize: run.universeSize, liquidSize: run.liquidSize, scoredSize: run.scoredSize,
    exclusionCounts: JSON.parse(run.exclusionCountsJson) as Readonly<Record<string, number>>,
    marketDataAt: run.marketDataAt,
    candidates: rows.map(({ readingsJson, ...row }) => ({
      ...row,
      companyName: row.companyName ?? nameBySymbol.get(row.symbol) ?? null,
      readings: JSON.parse(readingsJson) as Readonly<Record<string, number>>,
    })),
  }
}

export function countDetectorSessions(db: DatabaseSync, ruleVersion: string): number {
  return Number((db.prepare('SELECT count(*) AS n FROM radar_detector_runs WHERE rule_version = ?')
    .get(ruleVersion) as { n: number }).n)
}
