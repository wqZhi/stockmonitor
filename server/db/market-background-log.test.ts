import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import { listFearGreedHistory, recordFearGreedReading } from './market-background-log.ts'

const reading = (value: number, timestamp: string, rating = 'fear') => ({ value, rating, timestamp })
const OBSERVED = new Date('2026-09-10T21:00:00.000Z')

test('a reading is stored once per published timestamp, however often the page rebuilds', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(recordFearGreedReading(db, reading(33.3, '2026-09-10T12:00:00.000Z'), OBSERVED), true)
  assert.equal(recordFearGreedReading(db, reading(33.3, '2026-09-10T12:00:00.000Z'), OBSERVED), false,
    '同一发布时间重复写入应被忽略，不得因刷新而灌水')

  const history = listFearGreedHistory(db)
  assert.equal(history.length, 1)
  assert.equal(history[0].value, 33.3)
  assert.equal(history[0].rating, 'fear')
})

test('a new publication is appended and history reads back newest first', () => {
  const db = openSignalDatabase(':memory:')
  recordFearGreedReading(db, reading(33.3, '2026-09-09T12:00:00.000Z'), OBSERVED)
  recordFearGreedReading(db, reading(41, '2026-09-10T12:00:00.000Z', 'neutral'), OBSERVED)

  const history = listFearGreedHistory(db)
  assert.deepEqual(history.map((entry) => entry.value), [41, 33.3])
})

test('an absent or out-of-range reading is skipped rather than stored as a guess', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(recordFearGreedReading(db, undefined, OBSERVED), false)
  assert.equal(recordFearGreedReading(db, reading(101, '2026-09-10T12:00:00.000Z'), OBSERVED), false)
  assert.equal(recordFearGreedReading(db, reading(-1, '2026-09-10T12:00:00.000Z'), OBSERVED), false)
  assert.equal(recordFearGreedReading(db, reading(50, 'not-a-date'), OBSERVED), false)
  assert.equal(listFearGreedHistory(db).length, 0)
})

test('recording never throws, so a background failure cannot break the dashboard', () => {
  const db = openSignalDatabase(':memory:')
  db.exec('DROP TABLE market_background_readings')
  assert.equal(recordFearGreedReading(db, reading(33.3, '2026-09-10T12:00:00.000Z'), OBSERVED), false)
})

test('stored readings are append-only', () => {
  const db = openSignalDatabase(':memory:')
  recordFearGreedReading(db, reading(33.3, '2026-09-10T12:00:00.000Z'), OBSERVED)
  assert.throws(() => db.exec('UPDATE market_background_readings SET value = 99'), /append-only/)
  assert.throws(() => db.exec('DELETE FROM market_background_readings'), /append-only/)
})
