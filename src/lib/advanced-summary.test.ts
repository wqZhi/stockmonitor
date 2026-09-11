import assert from 'node:assert/strict'
import test from 'node:test'

import { summarizeAsset, voteSentence } from './advanced-summary.ts'
import type { AssetSnapshot } from '../data/dashboard.ts'
import type { SectorVote, SignalStage } from '../types.ts'

function vote(sector: SectorVote['sector'], direction: SectorVote['direction'], label = '读数'): SectorVote {
  return { sector, direction, strength: direction === 'NEUTRAL' ? 'NORMAL' : 'EXTREME', label }
}

function asset(votes: readonly SectorVote[], stage: SignalStage = 'WATCH', confirmations = 0): AssetSnapshot {
  return {
    id: 'SMH',
    name: '半导体 ETF',
    price: '560.34',
    change: '-2.43%',
    changeDirection: 'down',
    direction: 'BUY',
    stage,
    confirmations,
    confirmationsRequired: 2,
    source: 'test',
    updated: '静态',
    votes,
  }
}

test('splits evidence by the leading side rather than by raw direction', () => {
  const summary = summarizeAsset(asset([
    vote('price', 'BUY', '维持在关键支撑上方'),
    vote('rotation', 'BUY', '半导体相对强势'),
    vote('breadth', 'SELL', '仍然偏弱'),
  ]))
  assert.equal(summary.lead, 'BUY')
  assert.deepEqual(summary.supporting.map((item) => item.sector), ['price', 'rotation'])
  assert.deepEqual(summary.opposing.map((item) => item.sector), ['breadth'])
})

test('with no leading side every directional vote counts as an obstacle', () => {
  const summary = summarizeAsset(asset([vote('price', 'BUY'), vote('breadth', 'SELL')]))
  assert.equal(summary.lead, 'CONFLICT')
  assert.equal(summary.supporting.length, 0)
  assert.equal(summary.opposing.length, 2)
})

test('below Setup the next step counts independent evidence toward the threshold', () => {
  const summary = summarizeAsset(asset([vote('price', 'BUY'), vote('rotation', 'BUY')], 'WATCH'))
  assert.equal(summary.nextStep, '第 3 个独立方向证据（当前 2/3）')
})

test('a custom setup threshold flows into the next step instead of a hardcoded 3', () => {
  const single = asset([vote('price', 'BUY')])
  assert.equal(summarizeAsset(single).nextStep, '第 3 个独立方向证据（当前 1/3）')
  assert.equal(
    summarizeAsset(single, { watchSectors: 1, setupSectors: 2 }).nextStep,
    '第 2 个独立方向证据（当前 1/2）',
  )
})

test('at Setup the next step switches to confirmation progress', () => {
  const summary = summarizeAsset(asset([vote('price', 'BUY'), vote('breadth', 'BUY'), vote('rotation', 'BUY')], 'SETUP', 1))
  assert.equal(summary.nextStep, '确认条件（当前 1/2）')
})

test('an invalidated signal says so instead of implying progress', () => {
  assert.match(summarizeAsset(asset([vote('price', 'BUY')], 'INVALIDATED')).nextStep, /已失效/)
})

test('a vote sentence names the sector and quotes the real reading', () => {
  assert.equal(voteSentence(vote('rotation', 'BUY', '半导体相对强势')), '行业轮动：半导体相对强势')
})
