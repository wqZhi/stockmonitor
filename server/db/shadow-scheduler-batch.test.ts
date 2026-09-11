import assert from 'node:assert/strict'
import test from 'node:test'

import type { DatabaseSync } from 'node:sqlite'

import { openSignalDatabase } from './database.ts'
import { publishShadowSchedulerBatch } from './shadow-scheduler-batch.ts'
import {
  claimShadowSchedulerLease,
  claimShadowSchedulerRun,
  getLatestShadowSchedulerRun,
  type ShadowSchedulerLeaseToken,
} from './shadow-scheduler-log.ts'
import type { RecordShadowEvaluationInput } from './shadow-log.ts'

const cycleKey = '2026-08-03T13:30:00.000Z'
const completedAt = '2026-08-03T13:30:10.000Z'

function prepare(db: DatabaseSync): ShadowSchedulerLeaseToken {
  const lease = claimShadowSchedulerLease(db, {
    ownerId: 'publisher-a',
    now: cycleKey,
    expiresAt: '2026-08-03T13:31:00.000Z',
  })
  if (!lease.claimed) throw new Error('lease unavailable')
  const run = claimShadowSchedulerRun(db, {
    cycleKey,
    scheduledAt: cycleKey,
    startedAt: '2026-08-03T13:30:01.000Z',
    expectedEvaluations: 3,
    ruleVersion: 'v1.1-shadow',
    inputWatermark: 'PENDING',
    leaseToken: lease.token,
  })
  assert.equal(run.claimed, true)
  return lease.token
}

function evaluation(asset: 'SPY' | 'QQQ' | 'SMH'): RecordShadowEvaluationInput {
  return {
    asset,
    evaluatedAt: completedAt,
    ruleVersion: 'v1.1-shadow',
    diagnostic: {
      legacy: { direction: 'BUY', stage: 'WATCH' },
      candidate: { direction: 'BUY', stage: 'SETUP' },
      matchesLegacy: false,
      differences: ['stage'],
      userOutputSource: 'LEGACY',
      evaluationStatus: 'COMPUTED',
      dataQuality: {
        status: 'GOOD', allowsNewConfirmation: true, confidencePenalty: 0,
        blockingKeys: [], proxyKeys: [], observations: [],
      },
      capabilityCoverage: 'FULL',
      ruleValidationStatus: 'VALIDATED',
    },
  }
}

function batch(leaseToken: ShadowSchedulerLeaseToken, evaluations = ['SPY', 'QQQ', 'SMH'].map((asset) => evaluation(asset as 'SPY' | 'QQQ' | 'SMH'))) {
  return { cycleKey, completedAt, inputWatermark: 'snapshot:456', leaseToken, evaluations }
}

function count(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count
}

test('publishes exactly three scheduler evaluations and completes the run atomically', () => {
  const db = openSignalDatabase(':memory:')
  const token = prepare(db)
  const beforeSignals = count(db, 'signals')
  const beforeOutcomes = count(db, 'signal_outcomes')

  const result = publishShadowSchedulerBatch(db, batch(token))

  assert.equal(result.published, true)
  assert.equal(count(db, 'shadow_evaluations'), 3)
  assert.equal(count(db, 'signals'), beforeSignals)
  assert.equal(count(db, 'signal_outcomes'), beforeOutcomes)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'COMPLETED')
  const rows = db.prepare(`SELECT evaluation_source AS source, lease_generation AS generation
    FROM shadow_evaluations`).all() as unknown as Array<{ source: string; generation: number }>
  assert.ok(rows.every(({ source, generation }) => source === 'SCHEDULER' && generation === token.generation))
})

test('rejects incomplete or duplicate-asset batches without writes', () => {
  const db = openSignalDatabase(':memory:')
  const token = prepare(db)

  assert.deepEqual(publishShadowSchedulerBatch(db, batch(token, [evaluation('SPY'), evaluation('QQQ')])), {
    published: false, reason: 'INVALID_BATCH',
  })
  assert.deepEqual(publishShadowSchedulerBatch(db, batch(token, [evaluation('SPY'), evaluation('SPY'), evaluation('SMH')])), {
    published: false, reason: 'INVALID_BATCH',
  })
  assert.equal(count(db, 'shadow_evaluations'), 0)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'RUNNING')
})

test('lost lease prevents publication and leaves the abandoned run terminally failed', () => {
  const db = openSignalDatabase(':memory:')
  const oldToken = prepare(db)
  const takeover = claimShadowSchedulerLease(db, {
    ownerId: 'publisher-b', now: '2026-08-03T13:32:00.000Z', expiresAt: '2026-08-03T13:33:00.000Z',
  })
  assert.equal(takeover.claimed, true)

  assert.deepEqual(publishShadowSchedulerBatch(db, batch(oldToken)), {
    published: false, reason: 'LEASE_LOST',
  })
  assert.equal(count(db, 'shadow_evaluations'), 0)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'FAILED')
  assert.equal(getLatestShadowSchedulerRun(db)?.errorMessage, 'LEASE_LOST')
})

test('an insert failure rolls back prior assets and run completion', () => {
  const db = openSignalDatabase(':memory:')
  const token = prepare(db)
  db.exec(`CREATE TRIGGER reject_scheduler_qqq BEFORE INSERT ON shadow_evaluations
    WHEN NEW.evaluation_source = 'SCHEDULER' AND NEW.asset = 'QQQ'
    BEGIN SELECT RAISE(ABORT, 'forced failure'); END`)

  assert.deepEqual(publishShadowSchedulerBatch(db, batch(token)), {
    published: false, reason: 'PERSISTENCE_FAILED',
  })
  assert.equal(count(db, 'shadow_evaluations'), 0)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'RUNNING')
})
