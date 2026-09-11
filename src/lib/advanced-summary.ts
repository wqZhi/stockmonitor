import { sectors, type AssetSnapshot } from '../data/dashboard'
import type { Direction, SectorVote } from '../types'
import { deriveSignal, type StageThresholds } from './signal'

/** The four sectors that cast a direction vote; volatility and sentiment never do. */
export const DIRECTION_SECTORS = Object.freeze(['price', 'breadth', 'rotation', 'crossAsset'] as const)
export const CONTEXT_SECTORS = Object.freeze(['volatility', 'sentiment'] as const)

const SECTOR_LABEL = new Map(sectors.map((sector) => [sector.id, sector.label]))

export interface AssetSummary {
  /** Side the evidence currently leans to. NEUTRAL/CONFLICT means no side leads. */
  readonly lead: Direction
  readonly supporting: readonly SectorVote[]
  readonly opposing: readonly SectorVote[]
  /** What has to happen next for the stage to advance. */
  readonly nextStep: string
}

export function sectorLabel(sector: SectorVote['sector']): string {
  return SECTOR_LABEL.get(sector) ?? sector
}

export function voteSentence(vote: SectorVote): string {
  return `${sectorLabel(vote.sector)}：${vote.label}`
}

/**
 * `supporting` / `opposing` are relative to the leading side, so a card never shows
 * "支持" for evidence that argues the other way. With no lead, every directional vote
 * is listed as opposing — the disagreement itself is what blocks the stage.
 */
export function summarizeAsset(asset: AssetSnapshot, thresholds?: StageThresholds): AssetSummary {
  const signal = deriveSignal(asset.votes, thresholds)
  const setupSectors = thresholds?.setupSectors ?? 3
  const lead = signal.buyEvidence > signal.sellEvidence
    ? 'BUY'
    : signal.sellEvidence > signal.buyEvidence
      ? 'SELL'
      : signal.direction
  const directional = asset.votes.filter((vote) => vote.direction === 'BUY' || vote.direction === 'SELL')
  const supporting = lead === 'BUY' || lead === 'SELL'
    ? directional.filter((vote) => vote.direction === lead)
    : []
  const opposing = lead === 'BUY' || lead === 'SELL'
    ? directional.filter((vote) => vote.direction !== lead)
    : directional

  const leadCount = Math.max(signal.buyEvidence, signal.sellEvidence)
  const nextStep = asset.stage === 'INVALIDATED'
    ? '此前判断已失效，重新从观察开始'
    : asset.stage === 'CONFIRMED'
      ? '维持确认条件，否则回落至观察'
      : asset.stage === 'SETUP'
        ? `确认条件（当前 ${asset.confirmations}/${asset.confirmationsRequired}）`
        : `第 ${setupSectors} 个独立方向证据（当前 ${leadCount}/${setupSectors}）`

  return { lead, supporting, opposing, nextStep }
}
