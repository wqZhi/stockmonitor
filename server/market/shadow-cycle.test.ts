import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import {
  claimShadowSchedulerLease,
  getLatestShadowSchedulerRun,
  type ShadowSchedulerLeaseToken,
} from '../db/shadow-scheduler-log.ts'
import type { RecordShadowEvaluationInput } from '../db/shadow-log.ts'
import { runShadowSchedulerCycle } from './shadow-cycle.ts'

function lease(db: ReturnType<typeof openSignalDatabase>, scheduledAt: string): ShadowSchedulerLeaseToken {
  const now = new Date(scheduledAt)
  const claim = claimShadowSchedulerLease(db, {
    ownerId: 'test-runner',
    now: now.toISOString(),
    expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
  })
  if (!claim.claimed) throw new Error('Expected test lease')
  return claim.token
}

function fixedNow(scheduledAt: string): () => Date {
  const value = new Date(Date.parse(scheduledAt) + 1_000)
  return () => value
}

function evaluations(evaluatedAt: string): readonly RecordShadowEvaluationInput[] {
  return (['SPY', 'QQQ', 'SMH'] as const).map((asset) => ({
    asset,
    evaluatedAt,
    ruleVersion: 'test',
    diagnostic: {
      legacy: { direction: 'BUY', stage: 'WATCH' },
      candidate: { direction: 'BUY', stage: 'WATCH' },
      matchesLegacy: true,
      differences: [],
      userOutputSource: 'LEGACY',
      evaluationStatus: 'COMPUTED',
      dataQuality: {
        status: 'GOOD', allowsNewConfirmation: true, confidencePenalty: 0,
        blockingKeys: [], proxyKeys: [], observations: [],
      },
      capabilityCoverage: 'FULL',
      ruleValidationStatus: 'VALIDATED',
    },
  }))
}

function collection(evaluatedAt: string, inputWatermark: string) {
  return { evaluations: evaluations(evaluatedAt), inputWatermark }
}

test('closed sessions skip without writing a scheduler row or calling the collector', async () => {
  const db = openSignalDatabase(':memory:')
  const scheduledAt = '2026-12-25T15:00:00.000Z'
  let calls = 0
  const result = await runShadowSchedulerCycle({
    db,
    scheduledAt: new Date(scheduledAt),
    ruleVersion: 'test',
    leaseToken: lease(db, scheduledAt),
    now: fixedNow(scheduledAt),
    collect: async () => {
      calls += 1
      return collection(scheduledAt, 'unused')
    },
  })

  assert.deepEqual(result, { status: 'SKIPPED', reason: 'MARKET_CLOSED' })
  assert.equal(calls, 0)
  assert.equal(getLatestShadowSchedulerRun(db), undefined)
  db.close()
})

test('unchanged input watermark is skipped instead of publishing duplicate evidence', async () => {
  const db = openSignalDatabase(':memory:')
  const firstAt = '2026-08-03T14:00:00.000Z'
  const leaseToken = lease(db, firstAt)
  await runShadowSchedulerCycle({
    db, scheduledAt: new Date(firstAt), ruleVersion: 'test', leaseToken,
    now: fixedNow(firstAt), collect: async () => collection(firstAt, 'same-input'),
  })
  const secondAt = '2026-08-03T14:01:00.000Z'
  const result = await runShadowSchedulerCycle({
    db, scheduledAt: new Date(secondAt), ruleVersion: 'test', leaseToken,
    now: fixedNow(secondAt), collect: async () => collection(secondAt, 'same-input'),
  })

  assert.deepEqual(result, { status: 'SKIPPED', reason: 'NO_NEW_INPUT' })
  const count = db.prepare('SELECT COUNT(*) AS count FROM shadow_evaluations').get() as { count: number }
  assert.equal(count.count, 3)
  assert.equal(getLatestShadowSchedulerRun(db)?.status, 'SKIPPED')
  assert.equal(getLatestShadowSchedulerRun(db)?.inputWatermark, 'same-input')
})

test('an open-session cycle records completion and the collected input watermark', async () => {
  const db = openSignalDatabase(':memory:')
  const scheduledAt = '2026-08-03T14:00:00.000Z'
  const result = await runShadowSchedulerCycle({
    db,
    scheduledAt: new Date(scheduledAt),
    ruleVersion: 'test',
    leaseToken: lease(db, scheduledAt),
    now: fixedNow(scheduledAt),
    collect: async () => collection(scheduledAt, 'bars:2026-08-03T13:45Z'),
  })

  assert.deepEqual(result, { status: 'SUCCEEDED' })
  const latest = getLatestShadowSchedulerRun(db)
  assert.equal(latest?.status, 'COMPLETED')
  assert.equal(latest?.persistedEvaluations, 3)
  assert.equal(latest?.inputWatermark, 'bars:2026-08-03T13:45Z')
  db.close()
})

test('collector failures leave a sanitized failed heartbeat and can recover next cycle', async () => {
  const db = openSignalDatabase(':memory:')
  const firstAt = '2026-08-03T14:00:00.000Z'
  const leaseToken = lease(db, firstAt)
  const first = await runShadowSchedulerCycle({
    db,
    scheduledAt: new Date(firstAt),
    ruleVersion: 'test',
    leaseToken,
    now: fixedNow(firstAt),
    collect: async () => { throw new Error('provider token=top-secret') },
  })
  const failed = getLatestShadowSchedulerRun(db)

  const second = await runShadowSchedulerCycle({
    db,
    scheduledAt: new Date('2026-08-03T14:02:00.000Z'),
    ruleVersion: 'test',
    leaseToken,
    now: fixedNow('2026-08-03T14:02:00.000Z'),
    collect: async () => collection('2026-08-03T14:02:00.000Z', 'recovered'),
  })

  assert.deepEqual(first, { status: 'FAILED' })
  assert.equal(failed?.status, 'FAILED')
  assert.equal(failed?.errorMessage, 'SHADOW_SAMPLE_FAILED')
  assert.doesNotMatch(failed?.errorMessage ?? '', /secret/)
  assert.deepEqual(second, { status: 'SUCCEEDED' })
  db.close()
})

test('duplicate cycle claims are idempotent and do not call the collector twice', async () => {
  const db = openSignalDatabase(':memory:')
  const scheduledAt = '2026-08-03T14:00:00.000Z'
  let calls = 0
  const input = {
    db,
    scheduledAt: new Date(scheduledAt),
    ruleVersion: 'test',
    leaseToken: lease(db, scheduledAt),
    now: fixedNow(scheduledAt),
    collect: async () => {
      calls += 1
      return collection(scheduledAt, 'same-cycle')
    },
  }

  assert.deepEqual(await runShadowSchedulerCycle(input), { status: 'SUCCEEDED' })
  assert.deepEqual(await runShadowSchedulerCycle(input), { status: 'SKIPPED', reason: 'ALREADY_CLAIMED' })
  assert.equal(calls, 1)
  db.close()
})

test('losing the lease during collection publishes no stale shadow rows', async () => {
  const db = openSignalDatabase(':memory:')
  const scheduledAt = '2026-08-03T14:00:00.000Z'
  const oldToken = lease(db, scheduledAt)

  const result = await runShadowSchedulerCycle({
    db,
    scheduledAt: new Date(scheduledAt),
    ruleVersion: 'test',
    leaseToken: oldToken,
    now: fixedNow(scheduledAt),
    collect: async () => {
      const takeover = claimShadowSchedulerLease(db, {
        ownerId: 'replacement-runner',
        now: '2026-08-03T14:11:00.000Z',
        expiresAt: '2026-08-03T14:12:00.000Z',
      })
      assert.equal(takeover.claimed, true)
      return collection(scheduledAt, 'stale-worker')
    },
  })

  assert.deepEqual(result, { status: 'FAILED', reason: 'LEASE_LOST' })
  const shadowCount = db.prepare('SELECT COUNT(*) AS count FROM shadow_evaluations').get() as { count: number }
  assert.equal(shadowCount.count, 0)
  db.close()
})
