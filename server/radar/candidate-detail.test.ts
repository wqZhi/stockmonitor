import assert from 'node:assert/strict'
import test from 'node:test'

import type { RadarCandidateRow, RadarRankingSnapshot } from '../db/radar-ranking-repository.ts'
import { dimensionPercentiles, percentileOf } from './candidate-detail.ts'

const row = (symbol: string, momentum: number): RadarCandidateRow => ({
  sessionDate: '2026-09-15', symbol, companyName: null, rank: 1, score: 1,
  momentum12_1: momentum, return63: 0, annualVolatility: 1, distanceToSma: 0.02,
  returnExTopDays: 1, advUsd: 1e9, closePrice: 100, sessionsOnList: 1, previousRank: null,
})

const snapshot = (rows: readonly RadarCandidateRow[]): RadarRankingSnapshot => ({
  sessionDate: '2026-09-15', ruleVersion: 'rank-v1', rulesHash: 'a'.repeat(64),
  universeSize: 5000, liquidSize: 1000, scoredSize: rows.length, exclusionCounts: {},
  marketDataAt: '2026-09-15T20:00:00.000Z', candidates: rows,
})

test('分位是池内真实位置，不是编出来的综合分', () => {
  assert.equal(percentileOf([1, 2, 3, 4], 4), 100)
  assert.equal(percentileOf([1, 2, 3, 4], 1), 25)
  assert.equal(percentileOf([1, 2, 3, 4], 2.5), 50)
  assert.equal(percentileOf([], 5), 0, '空池返回 0 而不是抛错')
})

test('五个维度各自给出真实读数与池内分位', () => {
  const rows = [row('A', 1), row('B', 5), row('C', 10), row('TOP', 20)]
  const result = dimensionPercentiles(snapshot(rows), rows[3])
  assert.deepEqual(result.map((entry) => entry.dimension),
    ['momentum12_1', 'return63', 'distanceToSma', 'returnExTopDays', 'advUsd'])
  const momentum = result.find((entry) => entry.dimension === 'momentum12_1')
  assert.equal(momentum?.value, 20, '原始读数保留，不被归一化掉')
  assert.equal(momentum?.percentile, 100)
})

test('读数相同的池子里分位是 100，不是 50——它就在池子顶上并列', () => {
  const rows = [row('A', 5), row('B', 5)]
  assert.equal(dimensionPercentiles(snapshot(rows), rows[0])[0]?.percentile, 100)
})
