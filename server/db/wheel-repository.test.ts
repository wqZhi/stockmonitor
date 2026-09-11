import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { openSignalDatabase } from './database.ts'
import { SqliteWheelRepository, type AppendWheelLegObservation } from './wheel-repository.ts'
import { applyWheelMigration } from './migrations/v14-wheel.ts'
import { applyWheelObservationsMigration } from './migrations/v15-wheel-observations.ts'
import type { WheelLegInput } from '../../src/api/wheel.ts'

const input: WheelLegInput = {
  strategy: 'CASH_SECURED_PUT', symbol: 'QQQ', contracts: 1, underlyingPriceCents: 44_000,
  strikePriceCents: 43_000, optionPriceCents: 250, bidCents: 225, askCents: 275, limitPriceCents: 250,
  feesCents: 50, dte: 35, deltaBps: -2_000, ivBps: 2_800, ivPercentileBps: 6_500,
  marketDataAt: '2026-08-17T16:00:00.000Z', eventCheck: 'CLEAR', coverageConfirmed: true,
  assignmentPlanConfirmed: true, standardContractConfirmed: true,
}

const observation = Object.freeze({
  requestId: 'observation-request', marketDataAt: '2026-08-18T15:59:00.000Z',
  underlyingPriceCents: 43_750, optionMarkPriceCents: 125, dteRemaining: 34,
  estimatedCloseFeesCents: 4, underlyingSource: 'MANUAL' as const,
  note: '按计划观察', disciplineStatus: 'ON_PLAN' as const,
})

function createOpenLeg(repository: SqliteWheelRepository) {
  const cycle = repository.createCycle({ requestId: 'cycle-observation', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, 'cycle-observation', '2026-08-17T16:00:00Z')
  return repository.createLeg(input, cycle.id, 'leg-observation', 'leg-observation', '2026-08-17T16:00:00Z', { status: 'READY' }, 125, 'wheel-paper-v1', 'c'.repeat(64))
}

test('v14 wheel ledger persists settings, cycles, legs, and append-only events', () => {
  const db = openSignalDatabase(':memory:')
  const repository = new SqliteWheelRepository(db)
  assert.equal(db.prepare('SELECT version FROM schema_migrations WHERE version = 14').get()?.version, 14)
  const cycle = repository.createCycle({ requestId: 'cycle-request', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, 'cycle-1', '2026-08-17T16:00:00Z')
  const leg = repository.createLeg(input, cycle.id, 'leg-request', 'leg-1', '2026-08-17T16:00:00Z', { status: 'READY' }, 125, 'wheel-paper-v1', 'a'.repeat(64))
  assert.equal(repository.getSettings().profitTargetBps, 5_000)
  assert.equal(repository.listWorkspace('QQQ', 20).legs[0]?.id, 'leg-1')
  const closed = repository.recordEvent(leg, { requestId: 'event-request', event: 'CLOSED', optionPriceCents: 125, feesCents: 4 }, { legStatus: 'CLOSED', cycleStatus: 'CASH' }, '2026-08-18T16:00:00Z')
  assert.equal(closed.status, 'CLOSED')
  assert.equal(closed.realizedNetPnlCents, 12_446)
  assert.equal(repository.findCycle(cycle.id)?.closedAt, '2026-08-18T16:00:00Z')
  assert.throws(() => db.prepare('DELETE FROM wheel_leg_events').run(), /append-only/)
  assert.throws(() => db.prepare(`UPDATE wheel_leg_events SET note = 'changed'`).run(), /append-only/)
  assert.throws(() => db.prepare('DELETE FROM wheel_legs').run(), /append-only/)
  db.close()
})

test('wheel repository request ids are idempotent and settings are updated immutably', () => {
  const db = openSignalDatabase(':memory:')
  const repository = new SqliteWheelRepository(db)
  const first = repository.createCycle({ requestId: 'same', symbol: 'SPY', strategy: 'COVERED_CALL' }, 'cycle-1', '2026-08-17T16:00:00Z')
  const repeated = repository.createCycle({ requestId: 'same', symbol: 'SPY', strategy: 'COVERED_CALL' }, 'cycle-2', '2026-08-17T16:01:00Z')
  assert.equal(repeated.id, first.id)
  const settings = repository.saveSettings({ requestId: 'settings-1', dteMin: 21, dteMax: 42, profitTargetBps: 4_000 }, '2026-08-17T16:00:00Z')
  assert.equal(settings.dteMin, 21)
  assert.equal(repository.getSettings().dteMax, 42)
  db.close()
})

test('wheel repository atomically creates a first position and returns the same records on retry', () => {
  const db = openSignalDatabase(':memory:')
  const repository = new SqliteWheelRepository(db)
  const position = repository.createCycleAndLeg(
    { requestId: 'cycle-atomic', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, input, 'leg-atomic',
    'cycle-atomic-id', 'leg-atomic-id', '2026-08-17T16:00:00Z', { status: 'READY' }, 125, 'wheel-paper-v1', 'b'.repeat(64),
  )
  const repeated = repository.createCycleAndLeg(
    { requestId: 'cycle-atomic', symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, input, 'leg-atomic',
    'cycle-retry-id', 'leg-retry-id', '2026-08-17T16:01:00Z', { status: 'READY' }, 125, 'wheel-paper-v1', 'b'.repeat(64),
  )
  assert.equal(position.cycle.id, 'cycle-atomic-id')
  assert.equal(position.leg.id, 'leg-atomic-id')
  assert.equal(repeated.cycle.id, position.cycle.id)
  assert.equal(repeated.leg.id, position.leg.id)
  assert.equal(db.prepare('SELECT count(*) AS count FROM wheel_cycles').get()?.count, 1)
  assert.equal(db.prepare('SELECT count(*) AS count FROM wheel_legs').get()?.count, 1)
  db.close()
})

test('v15 upgrades a populated v14 ledger without changing existing rows', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
  applyWheelMigration(db)
  const repository = new SqliteWheelRepository(db)
  createOpenLeg(repository)
  const before = db.prepare('SELECT id, input_snapshot_json, snapshot_sha256 FROM wheel_legs').all()

  applyWheelObservationsMigration(db)
  applyWheelObservationsMigration(db)

  assert.deepEqual(db.prepare('SELECT id, input_snapshot_json, snapshot_sha256 FROM wheel_legs').all(), before)
  assert.equal(db.prepare('SELECT version FROM schema_migrations WHERE version = 15').get()?.version, 15)
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'wheel_leg_observations'").get()?.count, 1)
  db.close()
})

test('wheel observations are append-only, allow multiple entries per day, and are idempotent by requestId', () => {
  const db = openSignalDatabase(':memory:')
  const repository = new SqliteWheelRepository(db)
  const leg = createOpenLeg(repository)
  const append = (value: AppendWheelLegObservation, id: string, observedAt: string) => repository.appendObservation(leg.id, value, {
    id, observedAt, metrics: Object.freeze({ optionUnrealizedPnlCents: 12_446, stockUnrealizedPnlCents: null,
      combinedUnrealizedPnlCents: 12_446, targetProgressBps: 10_000, profitTargetReached: true, strikeDistanceBps: 174 }),
    flags: Object.freeze([Object.freeze({ code: 'PROFIT_TARGET_REACHED', severity: 'INFO' as const, label: '目标', detail: '已到达' })]),
    ruleVersion: 'wheel-observation-v1', snapshotSha256: 'd'.repeat(64),
  })
  const first = append(observation, 'observation-1', '2026-08-18T16:00:00.000Z')
  const repeated = append(observation, 'observation-retry', '2026-08-18T16:01:00.000Z')
  const second = append({ ...observation, requestId: 'observation-request-2', optionMarkPriceCents: 130 }, 'observation-2', '2026-08-18T18:00:00.000Z')

  assert.equal(first.created, true)
  assert.equal(repeated.created, false)
  assert.equal(repeated.observation.id, first.observation.id)
  assert.equal(second.created, true)
  assert.deepEqual(repository.listObservations(leg.id, 20).map(({ id }) => id), ['observation-2', 'observation-1'])
  assert.throws(() => append({ ...observation, underlyingPriceCents: 99 }, 'observation-conflict', '2026-08-18T19:00:00.000Z'), /requestId/)
  assert.throws(() => db.prepare("UPDATE wheel_leg_observations SET note = 'changed'").run(), /append-only/)
  assert.throws(() => db.prepare('DELETE FROM wheel_leg_observations').run(), /append-only/)
  db.close()
})

test('wheel observation insert re-checks OPEN status inside the repository transaction', () => {
  const db = openSignalDatabase(':memory:')
  const repository = new SqliteWheelRepository(db)
  const leg = createOpenLeg(repository)
  db.prepare("UPDATE wheel_legs SET status = 'CLOSED', closed_at = ? WHERE id = ?").run('2026-08-18T16:00:00Z', leg.id)

  assert.throws(() => repository.appendObservation(leg.id, observation, {
    id: 'observation-closed', observedAt: '2026-08-18T16:01:00.000Z',
    metrics: Object.freeze({ optionUnrealizedPnlCents: null, stockUnrealizedPnlCents: null,
      combinedUnrealizedPnlCents: null, targetProgressBps: null, profitTargetReached: null, strikeDistanceBps: 233 }),
    flags: Object.freeze([Object.freeze({ code: 'DTE_UNKNOWN', severity: 'UNKNOWN' as const, label: 'DTE', detail: '未知' })]),
    ruleVersion: 'wheel-observation-v1', snapshotSha256: 'e'.repeat(64),
  }), /OPEN/)
  assert.equal(db.prepare('SELECT count(*) AS count FROM wheel_leg_observations').get()?.count, 0)
  db.close()
})

test('a stale OPEN leg cannot append a second terminal event or overwrite the first result', () => {
  const db = openSignalDatabase(':memory:')
  const repository = new SqliteWheelRepository(db)
  const staleOpenLeg = createOpenLeg(repository)
  repository.recordEvent(staleOpenLeg, { requestId: 'terminal-first', event: 'CLOSED', optionPriceCents: 125 },
    { legStatus: 'CLOSED', cycleStatus: 'CASH' }, '2026-08-18T16:00:00Z')

  assert.throws(() => repository.recordEvent(staleOpenLeg, { requestId: 'terminal-race', event: 'ASSIGNED', optionPriceCents: 0 },
    { legStatus: 'ASSIGNED', cycleStatus: 'SHARES_HELD' }, '2026-08-18T16:00:01Z'), /OPEN/)
  assert.equal(repository.findLeg(staleOpenLeg.id)?.status, 'CLOSED')
  assert.equal(db.prepare("SELECT count(*) AS count FROM wheel_leg_events WHERE request_id = 'terminal-race'").get()?.count, 0)
  db.close()
})
