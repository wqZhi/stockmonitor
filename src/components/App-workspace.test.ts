import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveAvailableWorkspace, shouldRequestDashboardForWorkspace } from '../App.tsx'

test('Radar is independent from Dashboard readiness while the other analysis workspaces still request it', () => {
  assert.equal(shouldRequestDashboardForWorkspace('radar'), false)
  assert.equal(shouldRequestDashboardForWorkspace('wheel'), false)
  assert.equal(shouldRequestDashboardForWorkspace('quick'), true)
  assert.equal(shouldRequestDashboardForWorkspace('advanced'), true)
})

test('a stored Radar workspace fails closed to quick when its feature flag is disabled', () => {
  assert.equal(resolveAvailableWorkspace('radar', false), 'quick')
  assert.equal(resolveAvailableWorkspace('radar', true), 'radar')
  assert.equal(resolveAvailableWorkspace('wheel', false), 'wheel')
})
