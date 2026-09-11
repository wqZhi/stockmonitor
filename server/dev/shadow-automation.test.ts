import assert from 'node:assert/strict'
import test from 'node:test'

import { planShadowAutomation, type ShadowAutomationState } from './shadow-automation.ts'

const EMPTY_STATE: ShadowAutomationState = { reportedDates: [] }

test('runs health once per five-minute bucket during the NYSE session after startup grace', () => {
  const first = planShadowAutomation(new Date('2026-08-03T13:32:00.000Z'), EMPTY_STATE)
  assert.equal(first.runHealth, true)

  const duplicate = planShadowAutomation(new Date('2026-08-03T13:34:59.000Z'), first.state)
  assert.equal(duplicate.runHealth, false)

  const nextBucket = planShadowAutomation(new Date('2026-08-03T13:35:00.000Z'), duplicate.state)
  assert.equal(nextBucket.runHealth, true)
})

test('does not run health outside the trading session or during the opening grace period', () => {
  assert.equal(planShadowAutomation(new Date('2026-08-03T13:30:30.000Z'), EMPTY_STATE).runHealth, false)
  assert.equal(planShadowAutomation(new Date('2026-08-03T20:01:00.000Z'), EMPTY_STATE).runHealth, false)
  assert.equal(planShadowAutomation(new Date('2026-08-02T15:00:00.000Z'), EMPTY_STATE).runHealth, false)
})

test('runs one report after a delayed-data settlement window and supports a dev process started after close', () => {
  assert.equal(planShadowAutomation(new Date('2026-08-03T20:19:59.000Z'), EMPTY_STATE).reportDate, undefined)
  const afterClose = planShadowAutomation(new Date('2026-08-03T20:20:00.000Z'), EMPTY_STATE)
  assert.equal(afterClose.reportDate, '2026-08-03')

  const duplicate = planShadowAutomation(new Date('2026-08-03T21:00:00.000Z'), afterClose.state)
  assert.equal(duplicate.reportDate, undefined)
})

test('uses the NYSE early close and never reports weekends or unknown calendar dates', () => {
  assert.equal(
    planShadowAutomation(new Date('2026-11-27T18:20:00.000Z'), EMPTY_STATE).reportDate,
    '2026-11-27',
  )
  assert.equal(planShadowAutomation(new Date('2026-11-28T18:05:00.000Z'), EMPTY_STATE).reportDate, undefined)
  assert.equal(planShadowAutomation(new Date('2029-01-02T21:05:00.000Z'), EMPTY_STATE).reportDate, undefined)
})

test('returns new state objects without mutating the caller state', () => {
  const original: ShadowAutomationState = Object.freeze({ reportedDates: Object.freeze([]) })
  const result = planShadowAutomation(new Date('2026-08-03T20:20:00.000Z'), original)

  assert.deepEqual(original, { reportedDates: [] })
  assert.notEqual(result.state, original)
  assert.deepEqual(result.state.reportedDates, ['2026-08-03'])
})

test('plans one single-stock research run at close plus 20 minutes independently of the shadow report', () => {
  const initial: ShadowAutomationState = { reportedDates: [], researchedDates: [] }
  const beforeDue = planShadowAutomation(new Date('2026-08-14T20:19:59.000Z'), initial)
  assert.equal(beforeDue.researchDate, undefined)

  const due = planShadowAutomation(new Date('2026-08-14T20:20:00.000Z'), beforeDue.state)
  assert.equal(due.researchDate, '2026-08-14')
  assert.equal(due.reportDate, '2026-08-14')
  assert.deepEqual(due.state.researchedDates, ['2026-08-14'])
  assert.equal(planShadowAutomation(new Date('2026-08-14T20:30:00.000Z'), due.state).researchDate, undefined)
})
