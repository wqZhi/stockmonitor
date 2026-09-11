import assert from 'node:assert/strict'
import test from 'node:test'

import { marketSession } from './session'

test('classifies regular US market sessions in New York time', () => {
  assert.equal(marketSession(new Date('2026-07-30T14:00:00Z')), '交易中')
  assert.equal(marketSession(new Date('2026-07-30T12:00:00Z')), '盘前')
  assert.equal(marketSession(new Date('2026-07-30T21:00:00Z')), '盘后')
  assert.equal(marketSession(new Date('2026-08-01T15:00:00Z')), '休市')
})

test('uses the versioned NYSE calendar for holidays and early closes', () => {
  assert.equal(marketSession(new Date('2026-11-27T17:55:00Z')), '交易中')
  assert.equal(marketSession(new Date('2026-11-27T18:00:00Z')), '盘后')
  assert.equal(marketSession(new Date('2026-12-25T15:00:00Z')), '休市')
})
