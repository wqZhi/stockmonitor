import type { Direction, SectorVote, SignalStage } from '../types.ts'

export interface SignalResult {
  direction: Direction
  stage: SignalStage
  buyEvidence: number
  sellEvidence: number
}

export interface StageThresholds {
  watchSectors: number
  setupSectors: number
}

const DEFAULT_STAGE_THRESHOLDS: StageThresholds = { watchSectors: 2, setupSectors: 3 }

const DIRECTION_RANK = {
  NORMAL: 0,
  WATCH: 1,
  EXTREME: 2,
} as const

function strongestVote(
  votes: readonly SectorVote[],
  direction: 'BUY' | 'SELL',
): SectorVote | undefined {
  return votes
    .filter((vote) => vote.direction === direction)
    .reduce<SectorVote | undefined>((strongest, vote) => {
      if (!strongest || DIRECTION_RANK[vote.strength] > DIRECTION_RANK[strongest.strength]) {
        return vote
      }
      return strongest
    }, undefined)
}

export function deriveSignal(
  votes: readonly SectorVote[],
  stageThresholds: StageThresholds = DEFAULT_STAGE_THRESHOLDS,
): SignalResult {
  const bySector = new Map<string, SectorVote[]>()

  for (const vote of votes) {
    const sectorVotes = bySector.get(vote.sector) ?? []
    bySector.set(vote.sector, [...sectorVotes, vote])
  }

  let buyEvidence = 0
  let sellEvidence = 0

  for (const sectorVotes of bySector.values()) {
    const buy = strongestVote(sectorVotes, 'BUY')
    const sell = strongestVote(sectorVotes, 'SELL')

    if (buy && !sell) buyEvidence += 1
    if (sell && !buy) sellEvidence += 1
  }

  if (buyEvidence === sellEvidence && buyEvidence > 0) {
    const conflictStage: SignalStage = buyEvidence + sellEvidence >= stageThresholds.watchSectors ? 'WATCH' : 'NORMAL'
    return { direction: 'CONFLICT', stage: conflictStage, buyEvidence, sellEvidence }
  }

  const strongestSide = Math.max(buyEvidence, sellEvidence)
  const stage: SignalStage = strongestSide >= stageThresholds.setupSectors
    ? 'SETUP'
    : strongestSide >= stageThresholds.watchSectors ? 'WATCH' : 'NORMAL'

  if (buyEvidence > sellEvidence) {
    return { direction: 'BUY', stage, buyEvidence, sellEvidence }
  }

  if (sellEvidence > buyEvidence) {
    return { direction: 'SELL', stage, buyEvidence, sellEvidence }
  }

  return { direction: 'NEUTRAL', stage, buyEvidence, sellEvidence }
}
