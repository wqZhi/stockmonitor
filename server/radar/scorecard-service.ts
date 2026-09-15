import type { DatabaseSync } from 'node:sqlite'

import { listCommitments } from '../db/radar-commitment-repository.ts'
import {
  countOutcomesByStatus, listReturnForSession, listSettledOutcomes,
} from '../db/radar-ranking-repository.ts'
import { RANK_RULE_VERSION } from './ranker.ts'
import type { RadarHorizon } from './outcomes.ts'
import {
  buildCaptureScorecard, buildDiscoveryScorecard,
  type CaptureScorecard, type CommitmentResultRow, type DiscoveryScorecard,
} from './scorecard.ts'

/**
 * Assembles both scorecards from the ledgers.
 *
 * The commitment side needs a current price per holding, which only the caller can
 * supply — it comes from market data, not from the database. Passing it in keeps this
 * function free of IO and keeps a provider outage from silently turning into a 0% return:
 * a holding with no price is counted as unpriced, never as flat.
 */
export interface ScorecardInput {
  readonly database: DatabaseSync
  /** Latest close per ticker; a missing entry leaves that commitment unpriced. */
  readonly latestCloses: Readonly<Record<string, number>>
  readonly asOf: string
  /** Horizon used for the "buy the whole list" baseline on commitments. */
  readonly captureHorizon?: RadarHorizon
}

export interface RadarScorecards {
  readonly discovery: DiscoveryScorecard
  readonly capture: CaptureScorecard
  readonly captureHorizon: RadarHorizon
}

export function buildRadarScorecards(input: ScorecardInput): RadarScorecards {
  const captureHorizon = input.captureHorizon ?? '20D'
  const counts = countOutcomesByStatus(input.database)
  const discovery = buildDiscoveryScorecard({
    ruleVersion: RANK_RULE_VERSION,
    rows: listSettledOutcomes(input.database),
    pendingRows: counts.PENDING ?? 0,
    unresolvableRows: counts.UNRESOLVABLE ?? 0,
  })

  const commitments = listCommitments(input.database, { asOf: input.asOf })
  const rows: CommitmentResultRow[] = commitments.map((commitment) => {
    const closed = commitment.events.find((event) => event.kind === 'CLOSED')
    const exitPrice = closed?.price ?? null
    // 优先用每日检查记下的收盘价：名单会变，持仓不会跟着一起掉出去
    const currentPrice = commitment.status === 'CLOSED'
      ? exitPrice
      : commitment.latestCheck?.closePrice
        ?? input.latestCloses[commitment.ticker.toUpperCase()]
        ?? null
    return {
      commitmentId: commitment.id,
      ticker: commitment.ticker,
      entrySessionDate: commitment.entrySessionDate,
      entryPrice: commitment.entryPrice,
      status: commitment.status,
      currentPrice,
      listReturnPct: listReturnForSession(input.database, commitment.entrySessionDate, captureHorizon),
    }
  })

  return { discovery, capture: buildCaptureScorecard(rows), captureHorizon }
}
