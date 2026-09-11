import assert from 'node:assert/strict'
import test from 'node:test'

import { loadRuleConfig, type RuleConfig } from '../config/rules.ts'
import { openSignalDatabase } from '../db/database.ts'
import { claimShadowSchedulerLease } from '../db/shadow-scheduler-log.ts'
import type { RecordShadowEvaluationInput } from '../db/shadow-log.ts'
import type { ShadowScheduler, ShadowSchedulerCycleResult } from './shadow-scheduler.ts'
import { createShadowWorker } from './shadow-worker.ts'

function evaluations(at: string, ruleVersion: string): readonly RecordShadowEvaluationInput[] {
  return (['SPY', 'QQQ', 'SMH'] as const).map((asset) => ({
    asset,
    evaluatedAt: at,
    ruleVersion,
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

function fakeSchedulerFactory() {
  let runCycle: ((scheduledAt: Date) => Promise<ShadowSchedulerCycleResult>) | undefined
  let started = 0
  let stopped = 0
  const createScheduler = (input: { runCycle: (scheduledAt: Date) => Promise<ShadowSchedulerCycleResult> }): ShadowScheduler => {
    runCycle = input.runCycle
    return {
      tick: input.runCycle,
      start: () => { started += 1 },
      stop: async () => { stopped += 1 },
      isRunning: () => started > stopped,
    }
  }
  return {
    createScheduler,
    tick: (at: Date) => {
      if (!runCycle) throw new Error('scheduler not created')
      return runCycle(at)
    },
    starts: () => started,
    stops: () => stopped,
  }
}

test('does not start when another process owns the active lease', async () => {
  const db = openSignalDatabase(':memory:')
  claimShadowSchedulerLease(db, {
    ownerId: 'worker-a',
    now: '2026-08-03T13:59:00.000Z',
    expiresAt: '2026-08-03T14:01:00.000Z',
  })
  const scheduler = fakeSchedulerFactory()
  const worker = createShadowWorker({
    db,
    ownerId: 'worker-b',
    now: () => new Date('2026-08-03T13:59:30.000Z'),
    loadRules: loadRuleConfig,
    collect: async () => { throw new Error('must not collect') },
    createScheduler: scheduler.createScheduler,
  })

  assert.equal(await worker.start(), false)
  assert.equal(worker.isRunning(), false)
  assert.equal(scheduler.starts(), 0)
  db.close()
})

test('reloads rules every cycle and changes only fenced shadow infrastructure', async () => {
  const db = openSignalDatabase(':memory:')
  db.prepare(`INSERT INTO signals (
    asset, logged_at, market_session, direction, stage, buy_evidence, sell_evidence,
    price, rule_version, votes_json
  ) VALUES ('SPY', '2026-08-03T13:00:00.000Z', '盘前', 'BUY', 'WATCH', 1, 0, 100, 'legacy', '[]')`).run()
  const scheduler = fakeSchedulerFactory()
  let current = new Date('2026-08-03T13:59:00.000Z')
  let loads = 0
  const versions = ['worker-a', 'worker-b']
  const collected: string[] = []
  const worker = createShadowWorker({
    db,
    ownerId: 'unique-worker',
    now: () => current,
    leaseDurationMilliseconds: 10 * 60_000,
    loadRules: () => ({ ...loadRuleConfig(), ruleVersion: versions[loads++] ?? 'unexpected' }),
    collect: async (evaluatedAt, rules) => {
      collected.push(rules.ruleVersion)
      return { evaluations: evaluations(evaluatedAt.toISOString(), rules.ruleVersion), inputWatermark: rules.ruleVersion }
    },
    createScheduler: scheduler.createScheduler,
  })
  const beforeSignals = db.prepare('SELECT * FROM signals').all()
  const beforeOutcomes = db.prepare('SELECT * FROM signal_outcomes').all()

  assert.equal(await worker.start(), true)
  current = new Date('2026-08-03T14:00:01.000Z')
  assert.deepEqual(await scheduler.tick(new Date('2026-08-03T14:00:00.000Z')), { status: 'SUCCEEDED' })
  current = new Date('2026-08-03T14:01:01.000Z')
  assert.deepEqual(await scheduler.tick(new Date('2026-08-03T14:01:00.000Z')), { status: 'SUCCEEDED' })

  assert.deepEqual(collected, versions)
  assert.deepEqual(db.prepare('SELECT * FROM signals').all(), beforeSignals)
  assert.deepEqual(db.prepare('SELECT * FROM signal_outcomes').all(), beforeOutcomes)
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM shadow_evaluations').get() as { count: number }).count, 6)
  await worker.stop()
  db.close()
})

test('renews its lease and stops fail-closed after another generation takes over', async () => {
  const db = openSignalDatabase(':memory:')
  const scheduler = fakeSchedulerFactory()
  let current = new Date('2026-08-03T13:59:00.000Z')
  let renewal: (() => void) | undefined
  const fatalCodes: string[] = []
  const worker = createShadowWorker({
    db,
    ownerId: 'worker-a',
    now: () => current,
    loadRules: loadRuleConfig,
    collect: async () => { throw new Error('unused') },
    createScheduler: scheduler.createScheduler,
    setTimeoutFn: (callback) => {
      renewal = callback
      return 1
    },
    clearTimeoutFn: () => undefined,
    onFatal: (code) => fatalCodes.push(code),
  })

  assert.equal(await worker.start(), true)
  current = new Date('2026-08-03T14:02:00.000Z')
  const takeover = claimShadowSchedulerLease(db, {
    ownerId: 'worker-b',
    now: current.toISOString(),
    expiresAt: '2026-08-03T14:04:00.000Z',
  })
  assert.equal(takeover.claimed, true)
  renewal?.()
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(worker.isRunning(), false)
  assert.equal(scheduler.stops(), 1)
  assert.deepEqual(fatalCodes, ['LEASE_LOST'])
  db.close()
})
