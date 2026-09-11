import assert from 'node:assert/strict'
import test from 'node:test'

import { firstRegularOpenAfter } from './execution-time.ts'

test('selects the first NYSE regular open strictly after a decision becomes observable', () => {
  assert.deepEqual(firstRegularOpenAfter('2026-08-03T12:00:00.000Z'), {
    sessionDate: '2026-08-03',
    openAt: '2026-08-03T13:30:00.000Z',
  })
  assert.deepEqual(firstRegularOpenAfter('2026-08-03T14:00:00.000Z'), {
    sessionDate: '2026-08-04',
    openAt: '2026-08-04T13:30:00.000Z',
  })
  assert.deepEqual(firstRegularOpenAfter('2026-08-03T21:00:00.000Z'), {
    sessionDate: '2026-08-04',
    openAt: '2026-08-04T13:30:00.000Z',
  })
})

test('skips weekends and NYSE holidays without backfilling an earlier open', () => {
  assert.equal(firstRegularOpenAfter('2026-08-01T12:00:00.000Z')?.sessionDate, '2026-08-03')
  assert.equal(firstRegularOpenAfter('2026-09-07T12:00:00.000Z')?.sessionDate, '2026-09-08')
  assert.equal(firstRegularOpenAfter('2026-08-03T13:30:00.000Z')?.sessionDate, '2026-08-04')
})

test('fails closed for invalid timestamps and dates outside calendar coverage', () => {
  assert.equal(firstRegularOpenAfter('not-a-date'), undefined)
  assert.equal(firstRegularOpenAfter('2030-08-03T12:00:00.000Z'), undefined)
})
