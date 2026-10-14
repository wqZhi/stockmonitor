import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveAvailableWorkspace, shouldRequestDashboardForWorkspace } from '../App.tsx'

test('Plan, Radar and Wheel do not wait on Dashboard readiness', () => {
  assert.equal(shouldRequestDashboardForWorkspace('plan'), false)
  assert.equal(shouldRequestDashboardForWorkspace('radar'), false)
  assert.equal(shouldRequestDashboardForWorkspace('wheel'), false)
})

test('retired workspaces stored in preferences land on the plan', () => {
  for (const retired of ['quick', 'advanced', 'personalized', 'dip'] as const) {
    assert.equal(resolveAvailableWorkspace(retired, true), 'plan')
  }
})

test('a stored Radar workspace fails closed to the plan when its feature flag is disabled', () => {
  assert.equal(resolveAvailableWorkspace('radar', false), 'plan')
  assert.equal(resolveAvailableWorkspace('radar', true), 'radar')
  assert.equal(resolveAvailableWorkspace('wheel', false), 'wheel')
  assert.equal(resolveAvailableWorkspace('plan', false), 'plan')
})
