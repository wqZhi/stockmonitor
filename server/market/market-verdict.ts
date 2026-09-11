import { deriveSignal, type StageThresholds } from '../../src/lib/signal.ts'
import type { Direction, SectorId, SectorVote, SignalStage } from '../../src/types.ts'

/**
 * The only sectors whose reading is identical no matter which asset you look at:
 * breadth and crossAsset are market-wide by construction, and rotation falls back to
 * XLY/XLP for everything except SMH. `price` is deliberately absent — it is the one
 * asset-specific sector, so folding it in would make a "market" verdict depend on
 * whichever ticker happened to be selected.
 *
 * Callers must pass SPY's votes: for SMH the rotation vote is SMH/QQQ, which is not
 * a market reading.
 */
export const MARKET_WIDE_SECTORS: readonly SectorId[] = Object.freeze(['breadth', 'rotation', 'crossAsset'])

export interface MarketVerdict {
  readonly headline: string
  readonly detail: string
  readonly discipline: string
  readonly disciplineDetail: string
  readonly direction: Direction
  readonly stage: SignalStage
  readonly buyEvidence: number
  readonly sellEvidence: number
  /** Sectors actually counted. Fewer than MARKET_WIDE_SECTORS means votes were missing. */
  readonly countedSectors: readonly SectorId[]
}

function headlineFor(direction: Direction, stage: SignalStage): string {
  if (direction === 'CONFLICT') return '方向分歧，暂不追高'
  if (direction === 'NEUTRAL') return '中性，暂无方向证据'
  const leaning = direction === 'BUY' ? '多' : '空'
  if (stage === 'SETUP' || stage === 'CONFIRMED') return `市场偏${leaning}`
  if (stage === 'WATCH') return `中性偏${leaning}`
  return '中性，证据不足'
}

function disciplineFor(direction: Direction, stage: SignalStage): string {
  if (direction === 'SELL' && (stage === 'SETUP' || stage === 'CONFIRMED')) return '暂停新增，等待企稳'
  if (direction === 'SELL') return '维持纪律，放慢新增节奏'
  if (direction === 'BUY' && (stage === 'SETUP' || stage === 'CONFIRMED')) return '按计划分批，不追高'
  return '正常执行定投计划'
}

function describe(votes: readonly SectorVote[], sectorLabels: ReadonlyMap<SectorId, string>): string {
  if (votes.length === 0) return '三个市场级板块都没有可用读数，本结论不成立。'
  const phrase = (vote: SectorVote) => {
    const label = sectorLabels.get(vote.sector) ?? vote.sector
    const side = vote.direction === 'BUY' ? '买方' : vote.direction === 'SELL' ? '卖方' : '中性'
    return `${label}${side}（${vote.label}）`
  }
  return `${votes.map(phrase).join('，')}。`
}

/**
 * Aggregates existing market-wide votes into one reading. It introduces no threshold
 * of its own — the same `stage` thresholds the per-asset engine uses are applied to
 * the market-wide subset — so per-asset signals and their recorded samples are
 * untouched and the ruleVersion does not move.
 */
export function buildMarketVerdict(
  votes: readonly SectorVote[],
  sectorLabels: ReadonlyMap<SectorId, string>,
  stageThresholds?: StageThresholds,
): MarketVerdict {
  const marketVotes = MARKET_WIDE_SECTORS
    .map((sector) => votes.find((vote) => vote.sector === sector))
    .filter((vote): vote is SectorVote => vote !== undefined)
  const signal = deriveSignal(marketVotes, stageThresholds)
  return {
    headline: headlineFor(signal.direction, signal.stage),
    detail: describe(marketVotes, sectorLabels),
    discipline: disciplineFor(signal.direction, signal.stage),
    disciplineDetail: '在既定策略下按计划执行。本页仅供研究，不构成交易依据。',
    direction: signal.direction,
    stage: signal.stage,
    buyEvidence: signal.buyEvidence,
    sellEvidence: signal.sellEvidence,
    countedSectors: marketVotes.map((vote) => vote.sector),
  }
}
