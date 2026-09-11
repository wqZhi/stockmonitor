import assert from 'node:assert/strict'
import test from 'node:test'

import type { ShadowSchedulerRun } from '../db/shadow-scheduler-log.ts'
import { isShadowWorkerHealthy } from './shadow-health.ts'

const completed: ShadowSchedulerRun = {
  id: 1,
  cycleKey: '2026-08-03T14:00:00.000Z',
  scheduledAt: '2026-08-03T14:00:00.000Z',
  startedAt: '2026-08-03T14:00:01.000Z',
  heartbeatAt: '2026-08-03T14:00:02.000Z',
  completedAt: '2026-08-03T14:00:02.000Z',
  status: 'COMPLETED',
  skipReason: null,
  errorMessage: null,
  expectedEvaluations: 3,
  persistedEvaluations: 3,
  ruleVersion: 'rules-a',
  inputWatermark: 'SPY@a|QQQ@a|SMH@a',
  ownerId: 'worker-a',
  leaseGeneration: 1,
}

test('requires a recent complete three-asset publication during the session', () => {
  assert.equal(isShadowWorkerHealthy({
    inSession: true, latest: completed, latestAgeSeconds: 30, staleRunCount: 0,
  }), true)
  assert.equal(isShadowWorkerHealthy({
    inSession: true, latest: { ...completed, status: 'FAILED' }, latestAgeSeconds: 1, staleRunCount: 0,
  }), false)
  assert.equal(isShadowWorkerHealthy({
    inSession: true, latest: { ...completed, persistedEvaluations: 2 }, latestAgeSeconds: 1, staleRunCount: 0,
  }), false)
})

test('stale running work is unhealthy even outside the market session', () => {
  assert.equal(isShadowWorkerHealthy({
    inSession: false, latest: undefined, latestAgeSeconds: undefined, staleRunCount: 1,
  }), false)
  assert.equal(isShadowWorkerHealthy({
    inSession: false, latest: undefined, latestAgeSeconds: undefined, staleRunCount: 0,
  }), true)
})

test('a recent unchanged-input heartbeat remains healthy between five-minute bars', () => {
  assert.equal(isShadowWorkerHealthy({
    inSession: true,
    latest: {
      ...completed,
      status: 'SKIPPED',
      skipReason: 'NO_NEW_INPUT',
      persistedEvaluations: 0,
    },
    latestAgeSeconds: 30,
    staleRunCount: 0,
  }), true)
})
