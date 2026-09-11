import assert from 'node:assert/strict'
import test from 'node:test'

import { findNearbyEvent } from './events.ts'

const EVENTS = [
  { date: '2026-08-07', type: 'EMPLOYMENT' as const, label: '非农就业报告' },
  { date: '2026-08-12', type: 'CPI' as const, label: 'CPI' },
]

test('finds an event happening today as zero days away', () => {
  const result = findNearbyEvent(EVENTS, new Date('2026-08-07T14:00:00.000Z'))
  assert.deepEqual(result, { event: EVENTS[0], daysAway: 0 })
})

test('finds the soonest event within the look-ahead window', () => {
  const result = findNearbyEvent(EVENTS, new Date('2026-08-06T14:00:00.000Z'), 2)
  assert.deepEqual(result, { event: EVENTS[0], daysAway: 1 })
})

test('ignores events further out than the look-ahead window', () => {
  const result = findNearbyEvent(EVENTS, new Date('2026-08-01T14:00:00.000Z'), 2)
  assert.equal(result, undefined)
})

test('never looks backward at events that already passed', () => {
  const result = findNearbyEvent(EVENTS, new Date('2026-08-09T14:00:00.000Z'), 5)
  assert.deepEqual(result, { event: EVENTS[1], daysAway: 3 })
})

test('returns undefined when the calendar is empty', () => {
  assert.equal(findNearbyEvent([], new Date('2026-08-07T14:00:00.000Z')), undefined)
})
