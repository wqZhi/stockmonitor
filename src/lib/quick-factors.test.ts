import assert from 'node:assert/strict'
import test from 'node:test'

import { topFactors } from './quick-factors.ts'
import type { AssetSnapshot } from '../data/dashboard.ts'
import type { CoreAssetId, SectorVote } from '../types.ts'

function vote(sector: SectorVote['sector'], direction: SectorVote['direction'], strength: SectorVote['strength'], label = '读数'): SectorVote {
  return { sector, direction, strength, label }
}

function asset(id: CoreAssetId, votes: readonly SectorVote[]): AssetSnapshot {
  return {
    id,
    name: id,
    price: '100',
    change: '0%',
    changeDirection: 'up',
    direction: 'NEUTRAL',
    stage: 'NORMAL',
    confirmations: 0,
    confirmationsRequired: 2,
    source: 'test',
    updated: '静态',
    votes,
  }
}

const QUIET = [vote('price', 'NEUTRAL', 'NORMAL'), vote('breadth', 'NEUTRAL', 'NORMAL')]

test('ranks triggered evidence above readings that are merely near the threshold', () => {
  const factors = topFactors([
    asset('SPY', [vote('breadth', 'NEUTRAL', 'WATCH', '宽度接近'), vote('price', 'BUY', 'EXTREME', 'RSI(6) 19.0')]),
  ])
  assert.equal(factors[0]?.title, 'SPY · 价格与趋势买方证据')
  assert.equal(factors[1]?.title, '全市场 · 市场宽度接近阈值')
})

test('lists a market-wide sector once instead of repeating it per asset', () => {
  const shared = vote('crossAsset', 'SELL', 'EXTREME', '信用走弱')
  const factors = topFactors([asset('SPY', [shared]), asset('QQQ', [shared]), asset('SMH', [shared])])
  assert.equal(factors.length, 1)
  assert.equal(factors[0]?.id, 'market:crossAsset')
  assert.match(factors[0]?.title ?? '', /^全市场 · /)
})

test('marks volatility and sentiment as context that casts no direction vote', () => {
  const factors = topFactors([asset('SPY', [vote('sentiment', 'NEUTRAL', 'EXTREME', '今日 FOMC')])])
  assert.equal(factors[0]?.counted, false)
  assert.match(factors[0]?.detail ?? '', /不参与方向投票/)
})

test('a quiet session returns nothing rather than padding to three factors', () => {
  assert.deepEqual(topFactors([asset('SPY', QUIET)]), [])
})

test('never returns more than the requested limit', () => {
  const loud = [
    vote('price', 'BUY', 'EXTREME'),
    vote('breadth', 'BUY', 'EXTREME'),
    vote('rotation', 'SELL', 'EXTREME'),
    vote('crossAsset', 'BUY', 'EXTREME'),
    vote('volatility', 'NEUTRAL', 'EXTREME'),
  ]
  assert.equal(topFactors([asset('SPY', loud)]).length, 3)
  assert.equal(topFactors([asset('SPY', loud)], 5).length, 5)
})
