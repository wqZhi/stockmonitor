import type { RadarCandidateRow, RadarRankingSnapshot } from '../db/radar-ranking-repository.ts'

/**
 * Percentile of each reading within the pool that was actually ranked.
 *
 * The mockup this layout follows shows a 0–100 composite score and five weighted
 * dimension bars. Four of those five dimensions have no data source here, and a
 * composite would have to invent weights, so what fills the same shapes instead is a
 * percentile per reading — a real number, computed against the 200-odd candidates that
 * passed the same gates on the same session, and directly comparable across rows.
 *
 * A percentile says where this candidate sits among its peers. It says nothing about
 * what happens next, and the labels must not imply otherwise.
 */
export const DETAIL_DIMENSIONS = [
  'momentum12_1', 'return63', 'distanceToSma', 'returnExTopDays', 'advUsd',
] as const
export type DetailDimension = typeof DETAIL_DIMENSIONS[number]

export const DIMENSION_LABELS: Readonly<Record<DetailDimension, string>> = Object.freeze({
  momentum12_1: '12-1 动量',
  return63: '63 日涨幅',
  distanceToSma: '距 50 日均线',
  returnExTopDays: '去跳变涨幅',
  advUsd: '20 日成交额',
})

export interface DimensionPercentile {
  readonly dimension: DetailDimension
  readonly label: string
  readonly value: number
  /** 0–100, share of the ranked pool this candidate sits at or above. */
  readonly percentile: number
}

export function percentileOf(values: readonly number[], value: number): number {
  if (values.length === 0) return 0
  const atOrBelow = values.filter((other) => other <= value).length
  return Math.round((atOrBelow / values.length) * 100)
}

export function dimensionPercentiles(
  snapshot: RadarRankingSnapshot,
  candidate: RadarCandidateRow,
): readonly DimensionPercentile[] {
  return DETAIL_DIMENSIONS.map((dimension) => ({
    dimension,
    label: DIMENSION_LABELS[dimension],
    value: candidate[dimension],
    percentile: percentileOf(snapshot.candidates.map((row) => row[dimension]), candidate[dimension]),
  }))
}
