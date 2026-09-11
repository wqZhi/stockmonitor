import { sectors, type AssetSnapshot } from '../data/dashboard'
import type { SectorId, SectorVote } from '../types'

/** Shared across every asset, so they are listed once rather than three times. */
const MARKET_WIDE: readonly SectorId[] = ['breadth', 'rotation', 'crossAsset']

export interface QuickFactor {
  readonly id: string
  readonly title: string
  readonly detail: string
  readonly tone: 'buy' | 'sell' | 'context'
  /** False for volatility and sentiment: they supply context only and cast no direction vote. */
  readonly counted: boolean
}

const SECTOR_LABEL = new Map(sectors.map((sector) => [sector.id, sector.label]))

function score(vote: SectorVote): number {
  const directional = vote.direction === 'BUY' || vote.direction === 'SELL'
  if (vote.strength === 'EXTREME') return directional ? 4 : 2
  if (vote.strength === 'WATCH') return directional ? 3 : 1
  return 0
}

function toFactor(vote: SectorVote, id: string, scope: string): QuickFactor {
  const label = SECTOR_LABEL.get(vote.sector) ?? vote.sector
  const side = vote.direction === 'BUY' ? '买方证据' : vote.direction === 'SELL' ? '卖方证据' : '接近阈值'
  const counted = vote.sector !== 'volatility' && vote.sector !== 'sentiment'
  return {
    id,
    title: `${scope}${label}${side}`,
    detail: counted ? vote.label : `${vote.label}（背景读数，不参与方向投票）`,
    tone: vote.direction === 'BUY' ? 'buy' : vote.direction === 'SELL' ? 'sell' : 'context',
    counted,
  }
}

/**
 * Ranks what actually moved today: triggered evidence first, then readings merely near
 * their threshold. Nothing is padded — a quiet session returns fewer than `limit`
 * entries, because inventing a third factor would imply evidence that does not exist.
 */
export function topFactors(assets: readonly AssetSnapshot[], limit = 3): readonly QuickFactor[] {
  const reference = assets.find((asset) => asset.id === 'SPY') ?? assets[0]
  const shared = MARKET_WIDE
    .map((sector) => reference?.votes.find((vote) => vote.sector === sector))
    .filter((vote): vote is SectorVote => vote !== undefined)
    .map((vote) => ({ factor: toFactor(vote, `market:${vote.sector}`, '全市场 · '), vote }))
  const perAsset = assets.flatMap((asset) => asset.votes
    .filter((vote) => !MARKET_WIDE.includes(vote.sector))
    .map((vote) => ({ factor: toFactor(vote, `${asset.id}:${vote.sector}`, `${asset.id} · `), vote })))

  return [...shared, ...perAsset]
    .filter(({ vote }) => score(vote) > 0)
    .sort((left, right) => score(right.vote) - score(left.vote))
    .slice(0, limit)
    .map(({ factor }) => factor)
}
