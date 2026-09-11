import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NYSE_CALENDAR_VERSION,
  getNyseSessionWindow,
  getNyseTradingDay,
  isNyseTradingDay,
} from './nyse-calendar'

test('covers every official NYSE holiday in 2026', () => {
  const holidays = [
    '2026-01-01',
    '2026-01-19',
    '2026-02-16',
    '2026-04-03',
    '2026-05-25',
    '2026-06-19',
    '2026-07-03',
    '2026-09-07',
    '2026-11-26',
    '2026-12-25',
  ]

  for (const date of holidays) {
    const day = getNyseTradingDay(date)
    assert.equal(day.status, 'CLOSED', date)
    assert.equal(day.sessionType, 'HOLIDAY', date)
    assert.equal(isNyseTradingDay(date), false, date)
    assert.equal(getNyseSessionWindow(date), undefined, date)
  }
})

test('uses the official 2026-2028 NYSE 1pm early-close schedule', () => {
  const earlyCloses = [
    '2026-11-27',
    '2026-12-24',
    '2027-11-26',
    '2028-07-03',
    '2028-11-24',
  ]

  for (const date of earlyCloses) {
    const day = getNyseTradingDay(date)
    assert.equal(day.status, 'OPEN', date)
    assert.equal(day.sessionType, 'EARLY_CLOSE', date)
    assert.equal(day.openTimeEt, '09:30', date)
    assert.equal(day.closeTimeEt, '13:00', date)
  }

  assert.equal(getNyseTradingDay('2027-12-24').status, 'CLOSED')
  assert.equal(getNyseTradingDay('2026-07-02').sessionType, 'REGULAR')
})

test('returns regular 9:30-16:00 sessions and converts DST to UTC', () => {
  const winter = getNyseSessionWindow('2026-02-02')
  assert.deepEqual(winter, {
    openAt: '2026-02-02T14:30:00.000Z',
    closeAt: '2026-02-02T21:00:00.000Z',
  })

  const summer = getNyseSessionWindow('2026-07-06')
  assert.deepEqual(summer, {
    openAt: '2026-07-06T13:30:00.000Z',
    closeAt: '2026-07-06T20:00:00.000Z',
  })

  const earlyClose = getNyseSessionWindow('2026-11-27')
  assert.deepEqual(earlyClose, {
    openAt: '2026-11-27T14:30:00.000Z',
    closeAt: '2026-11-27T18:00:00.000Z',
  })

  assert.deepEqual(getNyseSessionWindow('2026-03-06'), {
    openAt: '2026-03-06T14:30:00.000Z',
    closeAt: '2026-03-06T21:00:00.000Z',
  })
  assert.deepEqual(getNyseSessionWindow('2026-03-09'), {
    openAt: '2026-03-09T13:30:00.000Z',
    closeAt: '2026-03-09T20:00:00.000Z',
  })
  assert.deepEqual(getNyseSessionWindow('2026-11-02'), {
    openAt: '2026-11-02T14:30:00.000Z',
    closeAt: '2026-11-02T21:00:00.000Z',
  })
})

test('closes weekends and fails closed outside the versioned range', () => {
  assert.deepEqual(getNyseTradingDay('2026-08-01'), {
    calendarVersion: NYSE_CALENDAR_VERSION,
    date: '2026-08-01',
    status: 'CLOSED',
    sessionType: 'WEEKEND',
    reason: 'Weekend',
  })

  for (const date of ['2025-12-31', '2029-01-02', 'not-a-date']) {
    const day = getNyseTradingDay(date)
    assert.equal(day.status, 'UNKNOWN', date)
    assert.equal(day.sessionType, 'OUT_OF_RANGE', date)
    assert.equal(isNyseTradingDay(date), false, date)
    assert.equal(getNyseSessionWindow(date), undefined, date)
  }
})

test('computes the official holiday rules throughout 2027 and 2028', () => {
  const holidays = [
    '2027-01-01',
    '2027-01-18',
    '2027-02-15',
    '2027-03-26',
    '2027-05-31',
    '2027-06-18',
    '2027-07-05',
    '2027-09-06',
    '2027-11-25',
    '2027-12-24',
    '2028-01-17',
    '2028-02-21',
    '2028-04-14',
    '2028-05-29',
    '2028-06-19',
    '2028-07-04',
    '2028-09-04',
    '2028-11-23',
    '2028-12-25',
  ]

  for (const date of holidays) {
    assert.equal(getNyseTradingDay(date).status, 'CLOSED', date)
  }

  // NYSE explicitly does not observe New Year's Day 2028 on Dec 31, 2027.
  assert.equal(getNyseTradingDay('2027-12-31').status, 'OPEN')
})
