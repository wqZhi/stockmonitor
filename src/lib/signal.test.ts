import assert from 'node:assert/strict'
import test from 'node:test'

import { deriveSignal } from './signal'

test('three independent buy sectors create a buy setup', () => {
  const result = deriveSignal([
    { sector: 'price', direction: 'BUY', strength: 'EXTREME', label: 'Oversold' },
    { sector: 'volatility', direction: 'BUY', strength: 'EXTREME', label: 'VXN extreme' },
    { sector: 'breadth', direction: 'BUY', strength: 'WATCH', label: 'Breadth weak' },
  ])

  assert.equal(result.direction, 'BUY')
  assert.equal(result.stage, 'SETUP')
  assert.equal(result.buyEvidence, 3)
  assert.equal(result.sellEvidence, 0)
})

test('equal buy and sell evidence is reported as conflict', () => {
  const result = deriveSignal([
    { sector: 'price', direction: 'BUY', strength: 'WATCH', label: 'Oversold' },
    { sector: 'volatility', direction: 'SELL', strength: 'WATCH', label: 'Volatility expanding' },
  ])

  assert.equal(result.direction, 'CONFLICT')
  assert.equal(result.stage, 'WATCH')
})

test('one isolated sector remains normal', () => {
  const result = deriveSignal([
    { sector: 'price', direction: 'SELL', strength: 'WATCH', label: 'Below VWAP' },
  ])

  assert.equal(result.direction, 'SELL')
  assert.equal(result.stage, 'NORMAL')
})

test('custom stage thresholds change when WATCH/SETUP are reached', () => {
  const votes = [
    { sector: 'price', direction: 'BUY', strength: 'WATCH', label: 'Oversold' },
    { sector: 'volatility', direction: 'BUY', strength: 'WATCH', label: 'Volatility high' },
  ] as const

  assert.equal(deriveSignal(votes).stage, 'WATCH')
  assert.equal(deriveSignal(votes, { watchSectors: 2, setupSectors: 2 }).stage, 'SETUP')
  assert.equal(deriveSignal(votes, { watchSectors: 3, setupSectors: 4 }).stage, 'NORMAL')
})
