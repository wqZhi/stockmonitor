import assert from 'node:assert/strict'
import test from 'node:test'

import { MARKET_WIDE_SECTORS, buildMarketVerdict } from './market-verdict.ts'
import type { SectorId, SectorVote } from '../../src/types.ts'

const LABELS = new Map<SectorId, string>([
  ['price', '价格与趋势'],
  ['breadth', '市场宽度'],
  ['rotation', '行业轮动'],
  ['crossAsset', '跨资产'],
])

function vote(sector: SectorId, direction: SectorVote['direction'], label = '读数'): SectorVote {
  return { sector, direction, strength: direction === 'NEUTRAL' ? 'NORMAL' : 'EXTREME', label }
}

test('counts only the three market-wide sectors and never the asset-specific price vote', () => {
  const verdict = buildMarketVerdict([
    vote('price', 'BUY'),
    vote('breadth', 'NEUTRAL'),
    vote('rotation', 'NEUTRAL'),
    vote('crossAsset', 'NEUTRAL'),
  ], LABELS)
  assert.deepEqual(verdict.countedSectors, MARKET_WIDE_SECTORS)
  assert.equal(verdict.buyEvidence, 0)
  assert.equal(verdict.headline, '中性，暂无方向证据')
})

test('two same-side market sectors read as a lean, three read as a market call', () => {
  const lean = buildMarketVerdict([vote('breadth', 'BUY'), vote('rotation', 'BUY'), vote('crossAsset', 'NEUTRAL')], LABELS)
  assert.equal(lean.headline, '中性偏多')
  assert.equal(lean.discipline, '正常执行定投计划')

  const call = buildMarketVerdict([vote('breadth', 'BUY'), vote('rotation', 'BUY'), vote('crossAsset', 'BUY')], LABELS)
  assert.equal(call.headline, '市场偏多')
  assert.equal(call.discipline, '按计划分批，不追高')
})

test('a bearish market call stops new additions instead of reading as a buy', () => {
  const verdict = buildMarketVerdict([vote('breadth', 'SELL'), vote('rotation', 'SELL'), vote('crossAsset', 'SELL')], LABELS)
  assert.equal(verdict.direction, 'SELL')
  assert.equal(verdict.headline, '市场偏空')
  assert.equal(verdict.discipline, '暂停新增，等待企稳')
})

test('opposing market sectors surface as disagreement, not as a direction', () => {
  const verdict = buildMarketVerdict([vote('breadth', 'SELL'), vote('crossAsset', 'BUY'), vote('rotation', 'NEUTRAL')], LABELS)
  assert.equal(verdict.direction, 'CONFLICT')
  assert.equal(verdict.headline, '方向分歧，暂不追高')
  assert.equal(verdict.discipline, '正常执行定投计划')
})

test('missing market votes shrink countedSectors and say the verdict does not hold', () => {
  const verdict = buildMarketVerdict([vote('price', 'BUY')], LABELS)
  assert.deepEqual(verdict.countedSectors, [])
  assert.match(verdict.detail, /不成立/)
})

test('the detail sentence quotes the real vote labels', () => {
  const verdict = buildMarketVerdict([
    vote('breadth', 'SELL', '宽度代理 5 日相对表现 −1.2%'),
    vote('crossAsset', 'BUY', '信用代理 HYG/LQD +0.4%'),
  ], LABELS)
  assert.match(verdict.detail, /市场宽度卖方（宽度代理 5 日相对表现 −1\.2%）/)
  assert.match(verdict.detail, /跨资产买方（信用代理 HYG\/LQD \+0\.4%）/)
})
