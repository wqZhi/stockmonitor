import assert from 'node:assert/strict'
import test from 'node:test'

import { DatabaseSync } from 'node:sqlite'

import { migrateDatabase, openSignalDatabase } from './database.ts'
import { RADAR_POSITION_LIFECYCLE_SCHEMA_VERSION as LATEST_SCHEMA_VERSION } from './migrations/v30-radar-position-lifecycle.ts'
import {
  claimShadowSchedulerLease,
  claimShadowSchedulerRun,
  completeShadowSchedulerRun,
  failShadowSchedulerRun,
  getLatestShadowSchedulerRun,
  getLatestCompletedInputWatermark,
  heartbeatShadowSchedulerLease,
  heartbeatShadowSchedulerRun,
  listStaleShadowSchedulerRuns,
  releaseShadowSchedulerLease,
  skipShadowSchedulerRun,
  type ShadowSchedulerLeaseToken,
} from './shadow-scheduler-log.ts'

const scheduledAt = '2026-08-03T13:30:00.000Z'
const startedAt = '2026-08-03T13:30:01.000Z'

function acquireLease(
  db: DatabaseSync,
  ownerId = 'scheduler-a',
  now = '2026-08-03T13:30:00.000Z',
  expiresAt = '2026-08-03T13:31:00.000Z',
): ShadowSchedulerLeaseToken {
  const result = claimShadowSchedulerLease(db, { ownerId, now, expiresAt })
  if (!result.claimed) throw new Error('Expected lease claim to succeed')
  return result.token
}

function runInput(leaseToken: ShadowSchedulerLeaseToken, cycleKey = scheduledAt) {
  return {
    cycleKey,
    scheduledAt: cycleKey,
    startedAt,
    expectedEvaluations: 3,
    ruleVersion: 'v1.1-shadow',
    inputWatermark: 'market-snapshot:123',
    leaseToken,
  }
}

test('open configures a bounded busy timeout and migrations remain idempotent', () => {
  const db = openSignalDatabase(':memory:')
  migrateDatabase(db)

  const timeout = db.prepare('PRAGMA busy_timeout').get() as { timeout: number }
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as unknown as Array<{ version: number }>

  assert.equal(timeout.timeout, 5_000)
  assert.deepEqual(versions.map(({ version }) => version), Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1))
})

test('v5 upgrades a stale v4 scheduler schema sequentially without duplicate-column races', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES (4, '2026-08-01T00:00:00.000Z');
    CREATE TABLE shadow_evaluations (
      id INTEGER PRIMARY KEY, asset TEXT NOT NULL,
      evaluation_status TEXT NOT NULL, error_code TEXT
    );
    CREATE TABLE shadow_scheduler_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_key TEXT NOT NULL UNIQUE,
      scheduled_at TEXT NOT NULL,
      started_at TEXT NOT NULL,
      heartbeat_at TEXT NOT NULL,
      completed_at TEXT,
      status TEXT NOT NULL,
      skip_reason TEXT,
      error_message TEXT,
      expected_evaluations INTEGER NOT NULL,
      persisted_evaluations INTEGER NOT NULL DEFAULT 0,
      rule_version TEXT NOT NULL,
      input_watermark TEXT NOT NULL
    );
    CREATE TABLE shadow_scheduler_lease (
      singleton_id INTEGER PRIMARY KEY,
      owner_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      heartbeat_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    INSERT INTO shadow_scheduler_lease VALUES (
      1, 'legacy-owner', '2026-08-03T13:30:00.000Z',
      '2026-08-03T13:30:00.000Z', '2026-08-03T13:31:00.000Z'
    );
  `)

  migrateDatabase(db)
  migrateDatabase(db)

  const runColumns = db.prepare('PRAGMA table_info(shadow_scheduler_runs)').all() as unknown as Array<{ name: string }>
  const leaseColumns = db.prepare('PRAGMA table_info(shadow_scheduler_lease)').all() as unknown as Array<{ name: string }>
  assert.ok(runColumns.some(({ name }) => name === 'owner_id'))
  assert.ok(runColumns.some(({ name }) => name === 'lease_generation'))
  assert.ok(leaseColumns.some(({ name }) => name === 'generation'))
  const upgradedClaim = claimShadowSchedulerLease(db, {
    ownerId: 'legacy-owner',
    now: '2026-08-03T13:31:00.000Z',
    expiresAt: '2026-08-03T13:32:00.000Z',
  })
  assert.equal(upgradedClaim.claimed && upgradedClaim.token.generation, 1)
})

test('run claim is idempotent and binds the run to its lease fencing token', () => {
  const db = openSignalDatabase(':memory:')
  const leaseToken = acquireLease(db)
  const input = runInput(leaseToken)

  const first = claimShadowSchedulerRun(db, input)
  const duplicate = claimShadowSchedulerRun(db, { ...input, startedAt: '2026-08-03T13:30:02.000Z' })
  const { leaseToken: _leaseToken, ...storedInput } = input

  assert.equal(first.claimed, true)
  assert.equal(duplicate.claimed, false)
  assert.deepEqual(getLatestShadowSchedulerRun(db), {
    id: 1,
    ...storedInput,
    ownerId: leaseToken.ownerId,
    leaseGeneration: leaseToken.generation,
    heartbeatAt: startedAt,
    completedAt: null,
    status: 'RUNNING',
    skipReason: null,
    errorMessage: null,
    persistedEvaluations: 0,
  })
})

test('completion requires the active token and the exact expected persisted count', () => {
  const db = openSignalDatabase(':memory:')
  const leaseToken = acquireLease(db)
  claimShadowSchedulerRun(db, runInput(leaseToken))

  assert.equal(completeShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:30:12.000Z',
    persistedEvaluations: 2,
    leaseToken,
  }), false)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'RUNNING')
  assert.equal(completeShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:30:12.000Z',
    persistedEvaluations: 3,
    inputWatermark: 'market-snapshot:456',
    leaseToken,
  }), true)
  assert.equal(getLatestShadowSchedulerRun(db)?.inputWatermark, 'market-snapshot:456')
})

test('an old fencing token cannot heartbeat, release, or finish a run after takeover', () => {
  const db = openSignalDatabase(':memory:')
  const oldToken = acquireLease(db)
  claimShadowSchedulerRun(db, runInput(oldToken))
  const takeover = claimShadowSchedulerLease(db, {
    ownerId: 'scheduler-b',
    now: '2026-08-03T13:32:00.000Z',
    expiresAt: '2026-08-03T13:33:00.000Z',
  })
  if (!takeover.claimed) throw new Error('Expected expired lease takeover')

  assert.equal(takeover.token.generation, oldToken.generation + 1)
  assert.equal(heartbeatShadowSchedulerLease(db, {
    leaseToken: oldToken,
    heartbeatAt: '2026-08-03T13:32:01.000Z',
    expiresAt: '2026-08-03T13:33:01.000Z',
  }), false)
  assert.equal(heartbeatShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    heartbeatAt: '2026-08-03T13:32:01.000Z',
    leaseToken: oldToken,
  }), false)
  assert.equal(completeShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:32:02.000Z',
    persistedEvaluations: 3,
    leaseToken: oldToken,
  }), false)
  assert.equal(failShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:32:02.000Z',
    persistedEvaluations: 0,
    sanitizedError: 'LEASE_LOST',
    leaseToken: oldToken,
  }), false)
  assert.equal(skipShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:32:02.000Z',
    reason: 'PREVIOUS_RUN_ACTIVE',
    leaseToken: oldToken,
  }), false)
  assert.equal(releaseShadowSchedulerLease(db, oldToken), false)
  assert.equal(releaseShadowSchedulerLease(db, takeover.token), true)
  const afterRelease = claimShadowSchedulerLease(db, {
    ownerId: 'scheduler-c',
    now: '2026-08-03T13:32:01.000Z',
    expiresAt: '2026-08-03T13:33:01.000Z',
  })
  assert.equal(afterRelease.claimed && afterRelease.token.generation, takeover.token.generation + 1)
})

test('an active lease cannot be reclaimed by reusing the same owner id', () => {
  const db = openSignalDatabase(':memory:')
  const token = acquireLease(db, 'shared-owner')

  assert.deepEqual(claimShadowSchedulerLease(db, {
    ownerId: 'shared-owner',
    now: '2026-08-03T13:30:30.000Z',
    expiresAt: '2026-08-03T13:31:30.000Z',
  }), { claimed: false })
  assert.equal(heartbeatShadowSchedulerLease(db, {
    leaseToken: token,
    heartbeatAt: '2026-08-03T13:30:30.000Z',
    expiresAt: '2026-08-03T13:31:30.000Z',
  }), true)
})

test('failure and skip accept only bounded operational codes', () => {
  const db = openSignalDatabase(':memory:')
  const leaseToken = acquireLease(db)
  claimShadowSchedulerRun(db, runInput(leaseToken))

  assert.throws(() => failShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:30:12.000Z',
    persistedEvaluations: 0,
    sanitizedError: 'token=secret' as 'UPSTREAM_TIMEOUT',
    leaseToken,
  }), /Unsupported scheduler error code/)
  assert.throws(() => skipShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:30:12.000Z',
    reason: 'arbitrary reason' as 'MARKET_CLOSED',
    leaseToken,
  }), /Unsupported scheduler skip reason/)

  assert.equal(failShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:30:12.000Z',
    persistedEvaluations: 1,
    sanitizedError: 'UPSTREAM_TIMEOUT',
    leaseToken,
  }), true)
  assert.equal(getLatestShadowSchedulerRun(db)?.errorMessage, 'UPSTREAM_TIMEOUT')
})

test('timestamps, lease order, and bounded metadata are validated before persistence', () => {
  const db = openSignalDatabase(':memory:')
  assert.throws(() => claimShadowSchedulerLease(db, {
    ownerId: 'scheduler-a',
    now: scheduledAt,
    expiresAt: scheduledAt,
  }), /expiresAt must be later/)
  const leaseToken = acquireLease(db)
  assert.throws(() => claimShadowSchedulerRun(db, {
    ...runInput(leaseToken),
    startedAt: '2026-08-03T13:29:59.000Z',
  }), /startedAt must not precede scheduledAt/)
  assert.throws(() => claimShadowSchedulerRun(db, {
    ...runInput(leaseToken),
    inputWatermark: 'x'.repeat(513),
  }), /inputWatermark must be at most 512/)
})

test('stale query returns only fenced running cycles older than the cutoff', () => {
  const db = openSignalDatabase(':memory:')
  const leaseToken = acquireLease(db)
  claimShadowSchedulerRun(db, runInput(leaseToken))

  assert.deepEqual(
    listStaleShadowSchedulerRuns(db, '2026-08-03T13:30:02.000Z').map(({ cycleKey }) => cycleKey),
    [scheduledAt],
  )
})

test('a lease takeover terminally recovers abandoned RUNNING rows', () => {
  const db = openSignalDatabase(':memory:')
  const oldToken = acquireLease(db)
  claimShadowSchedulerRun(db, runInput(oldToken))

  const takeover = claimShadowSchedulerLease(db, {
    ownerId: 'replacement',
    now: '2026-08-03T13:32:00.000Z',
    expiresAt: '2026-08-03T13:34:00.000Z',
  })

  assert.equal(takeover.claimed, true)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'FAILED')
  assert.equal(getLatestShadowSchedulerRun(db)?.errorMessage, 'LEASE_LOST')
  assert.equal(getLatestShadowSchedulerRun(db)?.completedAt, '2026-08-03T13:32:00.000Z')
})

test('latest completed watermark is isolated by rule version', () => {
  const db = openSignalDatabase(':memory:')
  const token = acquireLease(db)
  claimShadowSchedulerRun(db, runInput(token))
  completeShadowSchedulerRun(db, {
    cycleKey: scheduledAt,
    completedAt: '2026-08-03T13:30:10.000Z',
    persistedEvaluations: 3,
    inputWatermark: 'rules-v1-input',
    leaseToken: token,
  })

  assert.equal(getLatestCompletedInputWatermark(db, 'v1.1-shadow'), 'rules-v1-input')
  assert.equal(getLatestCompletedInputWatermark(db, 'other-rules'), undefined)
})
