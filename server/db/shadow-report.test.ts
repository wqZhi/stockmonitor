import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import { analyzeShadowCanary } from '../market/shadowCanary.ts'
import {
  getShadowCanaryPriorStates,
  getShadowReportRuleVersion,
  listShadowCanaryRows,
} from './shadow-report.ts'

test('lists only rows belonging to the requested New York calendar date', () => {
  const db = openSignalDatabase(':memory:')
  const insert = db.prepare(`
    INSERT INTO shadow_evaluations (
      evaluated_at, asset, legacy_direction, legacy_stage,
      candidate_direction, candidate_stage, evaluation_status, error_code, matches_legacy,
      data_quality_status, confirmation_allowed, capability_coverage,
      rule_validation_status, differences_json, rule_version
    ) VALUES (?, 'SPY', 'BUY', 'WATCH', 'BUY', 'WATCH', 'COMPUTED', NULL, 1,
      'GOOD', 1, 'FULL', 'VALID', '[]', 'test')
  `)
  insert.run('2026-08-03T03:59:00.000Z')
  insert.run('2026-08-03T04:00:00.000Z')
  insert.run('2026-08-04T03:59:59.000Z')
  insert.run('2026-08-04T04:00:00.000Z')
  db.prepare(`
    INSERT INTO shadow_evaluations (
      evaluated_at, asset, legacy_direction, legacy_stage,
      candidate_direction, candidate_stage, evaluation_status, error_code, matches_legacy,
      data_quality_status, confirmation_allowed, capability_coverage,
      rule_validation_status, differences_json, rule_version
    ) VALUES ('2026-08-03T12:00:00.000Z', 'SPY', 'BUY', 'WATCH', 'BUY', 'SETUP',
      'COMPUTED', NULL, 0, 'GOOD', 1, 'FULL', 'VALID', '[]', 'test')
  `).run()

  const rows = listShadowCanaryRows(db, '2026-08-03', { includeDashboard: true })

  assert.deepEqual(rows.map((row) => row.evaluatedAt), [
    '2026-08-03T04:00:00.000Z',
    '2026-08-03T12:00:00.000Z',
    '2026-08-04T03:59:59.000Z',
  ])
  assert.equal(rows[0]?.confirmationAllowed, true)
  assert.deepEqual(getShadowCanaryPriorStates(db, '2026-08-03', { includeDashboard: true }), { SPY: 'SETUP' })
  db.close()
})

test('scheduler reports select one latest rule-version cohort and expose its input watermark', () => {
  const db = openSignalDatabase(':memory:')
  const insertRun = db.prepare(`INSERT INTO shadow_scheduler_runs (
    cycle_key, scheduled_at, started_at, heartbeat_at, completed_at, status,
    expected_evaluations, persisted_evaluations, rule_version, input_watermark,
    owner_id, lease_generation
  ) VALUES (?, ?, ?, ?, ?, 'COMPLETED', 3, 3, ?, ?, 'test', 1)`)
  insertRun.run(
    '2026-08-03T14:00:00.000Z', '2026-08-03T14:00:00.000Z', '2026-08-03T14:00:00.000Z',
    '2026-08-03T14:00:00.000Z', '2026-08-03T14:00:01.000Z', 'rules-a', 'input-a',
  )
  const firstId = Number((db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id)
  insertRun.run(
    '2026-08-03T14:05:00.000Z', '2026-08-03T14:05:00.000Z', '2026-08-03T14:05:00.000Z',
    '2026-08-03T14:05:00.000Z', '2026-08-03T14:05:01.000Z', 'rules-b', 'input-b',
  )
  const secondId = Number((db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id)
  const insertEvaluation = db.prepare(`INSERT INTO shadow_evaluations (
    evaluated_at, asset, legacy_direction, legacy_stage, candidate_direction, candidate_stage,
    evaluation_status, error_code, matches_legacy, data_quality_status, confirmation_allowed,
    capability_coverage, rule_validation_status, differences_json, rule_version,
    scheduler_run_id, evaluation_source, lease_generation
  ) VALUES (?, 'SPY', 'BUY', 'WATCH', 'BUY', 'WATCH', 'COMPUTED', NULL, 1,
    'GOOD', 1, 'FULL', 'VALID', '[]', ?, ?, 'SCHEDULER', 1)`)
  insertEvaluation.run('2026-08-03T14:00:00.000Z', 'rules-a', firstId)
  insertEvaluation.run('2026-08-03T14:05:00.000Z', 'rules-b', secondId)

  const cohort = getShadowReportRuleVersion(db, '2026-08-03')
  const rows = listShadowCanaryRows(db, '2026-08-03')

  assert.equal(cohort, 'rules-b')
  assert.deepEqual(rows.map(({ inputWatermark }) => inputWatermark), ['input-b'])

  db.prepare(`INSERT INTO shadow_scheduler_runs (
    cycle_key, scheduled_at, started_at, heartbeat_at, completed_at, status,
    expected_evaluations, persisted_evaluations, rule_version, input_watermark,
    owner_id, lease_generation
  ) VALUES (
    '2026-08-03T14:10:00.000Z', '2026-08-03T14:10:00.000Z', '2026-08-03T14:10:00.000Z',
    '2026-08-03T14:10:00.000Z', '2026-08-03T14:10:01.000Z', 'FAILED',
    3, 0, 'rules-c', 'PENDING', 'test', 1
  )`).run()
  const failedCohort = getShadowReportRuleVersion(db, '2026-08-03')
  assert.equal(failedCohort, 'rules-c')
  assert.deepEqual(listShadowCanaryRows(db, '2026-08-03', { ruleVersion: failedCohort }), [])
  db.close()
})

test('report boundary preserves unexpected assets so the canary blocks them', () => {
  const db = openSignalDatabase(':memory:')
  db.prepare(`INSERT INTO shadow_scheduler_runs (
    cycle_key, scheduled_at, started_at, heartbeat_at, completed_at, status,
    expected_evaluations, persisted_evaluations, rule_version, input_watermark,
    owner_id, lease_generation
  ) VALUES (
    '2026-08-03T14:00:00.000Z', '2026-08-03T14:00:00.000Z', '2026-08-03T14:00:00.000Z',
    '2026-08-03T14:00:00.000Z', '2026-08-03T14:00:01.000Z', 'COMPLETED',
    3, 3, 'rules-a', 'input-a', 'test', 1
  )`).run()
  const runId = Number((db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id)
  db.prepare(`INSERT INTO shadow_evaluations (
    evaluated_at, asset, legacy_direction, legacy_stage, candidate_direction, candidate_stage,
    evaluation_status, error_code, matches_legacy, data_quality_status, confirmation_allowed,
    capability_coverage, rule_validation_status, differences_json, rule_version,
    scheduler_run_id, evaluation_source, lease_generation
  ) VALUES ('2026-08-03T14:00:00.000Z', 'IWM', 'BUY', 'WATCH', 'BUY', 'WATCH',
    'COMPUTED', NULL, 1, 'GOOD', 1, 'FULL', 'VALID', '[]', 'rules-a', ?, 'SCHEDULER', 1)`)
    .run(runId)

  const rows = listShadowCanaryRows(db, '2026-08-03')
  const report = analyzeShadowCanary('2026-08-03', rows)
  assert.deepEqual(rows.map(({ asset }) => asset), ['IWM'])
  assert.equal(report.metrics.unexpectedAssetCount, 1)
  assert.equal(report.status, 'INSUFFICIENT_DATA')
  db.close()
})
