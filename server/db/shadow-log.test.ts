import assert from 'node:assert/strict'
import test from 'node:test'

import { DatabaseSync } from 'node:sqlite'

import { migrateDatabase, openSignalDatabase } from './database.ts'
import { RADAR_POSITION_LIFECYCLE_SCHEMA_VERSION as LATEST_SCHEMA_VERSION } from './migrations/v30-radar-position-lifecycle.ts'
import {
  getLatestCompletedSchedulerShadowState,
  getLatestShadowState,
  recordShadowEvaluation,
} from './shadow-log.ts'
import {
  claimShadowSchedulerLease,
  claimShadowSchedulerRun,
  completeShadowSchedulerRun,
} from './shadow-scheduler-log.ts'
import { recordSignalTransition } from './signal-log.ts'
import type { SectorVote } from '../../src/types.ts'

const dataQuality = {
  status: 'PROXY' as const,
  allowsNewConfirmation: true,
  confidencePenalty: 0.15,
  blockingKeys: [],
  proxyKeys: ['breadth'],
  observations: [],
}

function diagnostic(stage: 'WATCH' | 'SETUP') {
  return {
    legacy: { direction: 'BUY' as const, stage: 'SETUP' as const },
    candidate: { direction: 'BUY' as const, stage },
    matchesLegacy: stage === 'SETUP',
    differences: stage === 'SETUP' ? [] : ['阶段：SETUP → WATCH'],
    userOutputSource: 'LEGACY' as const,
    evaluationStatus: 'COMPUTED' as const,
    dataQuality,
    capabilityCoverage: 'PARTIAL' as const,
    ruleValidationStatus: 'UNVALIDATED' as const,
  }
}

function diagnosticWithObservation(stage: 'WATCH' | 'SETUP', marketDataAt: string) {
  return {
    ...diagnostic(stage),
    candidateObservation: {
      marketDataAt,
      votes: [{
        sector: 'breadth' as const,
        direction: 'BUY' as const,
        strength: 'WATCH' as const,
        label: '宽度偏弱',
        value: -1.2,
      } satisfies SectorVote],
    },
  }
}

test('shadow previous state is independent from the official signal log', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, {
    asset: 'QQQ',
    loggedAt: '2026-08-01T14:00:00.000Z',
    marketSession: '交易中',
    direction: 'BUY',
    stage: 'SETUP',
    buyEvidence: 3,
    sellEvidence: 0,
    price: 100,
    ruleVersion: 'v0.2-mvp',
    votes: [],
  })

  assert.equal(getLatestShadowState(db, 'QQQ', 'v0.2-mvp'), undefined)
})

test('shadow evaluations append and expose only the candidate as shadow previous state', () => {
  const db = openSignalDatabase(':memory:')
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:00:00.000Z',
    ruleVersion: 'v0.2-mvp',
    diagnostic: diagnostic('WATCH'),
  })
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:01:00.000Z',
    ruleVersion: 'v0.2-mvp',
    diagnostic: diagnostic('SETUP'),
  })

  assert.deepEqual(getLatestShadowState(db, 'QQQ', 'v0.2-mvp'), {
    direction: 'BUY',
    stage: 'SETUP',
    loggedAt: '2026-08-01T14:01:00.000Z',
  })
  const row = db.prepare('SELECT COUNT(*) AS count FROM shadow_evaluations').get() as { count: number }
  assert.equal(row.count, 2)
})

test('shadow previous state is isolated by rule cohort', () => {
  const db = openSignalDatabase(':memory:')
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:00:00.000Z',
    ruleVersion: 'rules-old',
    diagnostic: diagnostic('SETUP'),
  })

  assert.equal(getLatestShadowState(db, 'QQQ', 'rules-new'), undefined)
  assert.equal(getLatestShadowState(db, 'QQQ', 'rules-old')?.stage, 'SETUP')
})

test('shadow previous state retains candidate observations for post-Setup confirmation', () => {
  const db = openSignalDatabase(':memory:')
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:00:00.000Z',
    ruleVersion: 'v0.2-mvp',
    diagnostic: diagnosticWithObservation('SETUP', '2026-08-01T13:55:00.000Z'),
  })

  const latest = getLatestShadowState(db, 'QQQ', 'v0.2-mvp')
  assert.equal(latest?.marketDataAt, '2026-08-01T13:55:00.000Z')
  assert.equal(latest?.votes?.[0]?.value, -1.2)
})

test('an ERROR evaluation never advances shadow previous state', () => {
  const db = openSignalDatabase(':memory:')
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:00:00.000Z',
    ruleVersion: 'v0.2-mvp',
    diagnostic: diagnostic('WATCH'),
  })
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:01:00.000Z',
    ruleVersion: 'v0.2-mvp',
    diagnostic: {
      ...diagnostic('SETUP'),
      evaluationStatus: 'ERROR',
      errorCode: 'SHADOW_EVALUATION_FAILED',
    },
  })

  assert.equal(getLatestShadowState(db, 'QQQ', 'v0.2-mvp')?.stage, 'WATCH')
})

test('scheduler history ignores dashboard rows and incomplete scheduler runs', () => {
  const db = openSignalDatabase(':memory:')
  recordShadowEvaluation(db, {
    asset: 'QQQ', evaluatedAt: '2026-08-03T13:59:00.000Z', ruleVersion: 'rules-a',
    diagnostic: diagnostic('WATCH'),
  })
  const lease = claimShadowSchedulerLease(db, {
    ownerId: 'worker-a',
    now: '2026-08-03T14:00:00.000Z',
    expiresAt: '2026-08-03T14:10:00.000Z',
  })
  assert.equal(lease.claimed, true)
  if (!lease.claimed) throw new Error('lease not claimed')
  const completed = claimShadowSchedulerRun(db, {
    cycleKey: '2026-08-03T14:00:00.000Z',
    scheduledAt: '2026-08-03T14:00:00.000Z',
    startedAt: '2026-08-03T14:00:01.000Z',
    expectedEvaluations: 1,
    ruleVersion: 'rules-a',
    inputWatermark: 'watermark-a',
    leaseToken: lease.token,
  })
  assert.ok(completed.run)
  recordShadowEvaluation(db, {
    asset: 'QQQ', evaluatedAt: '2026-08-03T14:00:00.000Z', ruleVersion: 'rules-a',
    diagnostic: diagnostic('SETUP'), schedulerRunId: completed.run?.id, leaseGeneration: lease.token.generation,
  })
  completeShadowSchedulerRun(db, {
    cycleKey: '2026-08-03T14:00:00.000Z',
    completedAt: '2026-08-03T14:00:02.000Z',
    persistedEvaluations: 1,
    leaseToken: lease.token,
  })
  recordShadowEvaluation(db, {
    asset: 'QQQ', evaluatedAt: '2026-08-03T14:01:00.000Z', ruleVersion: 'rules-a',
    diagnostic: diagnostic('WATCH'),
  })

  assert.equal(getLatestShadowState(db, 'QQQ', 'rules-a')?.stage, 'WATCH')
  assert.equal(getLatestCompletedSchedulerShadowState(db, 'QQQ', 'rules-a')?.stage, 'SETUP')
})

test('database records the additive migration versions', () => {
  const db = openSignalDatabase(':memory:')
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as unknown as Array<{ version: number }>
  assert.deepEqual(versions.map((row) => row.version), Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1))
})

test('migrates an existing v2 shadow table before writing new evaluations', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES (2, '2026-08-01T00:00:00.000Z');
    CREATE TABLE shadow_evaluations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evaluated_at TEXT NOT NULL,
      asset TEXT NOT NULL,
      legacy_direction TEXT NOT NULL,
      legacy_stage TEXT NOT NULL,
      candidate_direction TEXT NOT NULL,
      candidate_stage TEXT NOT NULL,
      matches_legacy INTEGER NOT NULL,
      data_quality_status TEXT NOT NULL,
      confirmation_allowed INTEGER NOT NULL,
      capability_coverage TEXT NOT NULL,
      rule_validation_status TEXT NOT NULL,
      differences_json TEXT NOT NULL,
      rule_version TEXT NOT NULL
    );
  `)

  migrateDatabase(db)
  recordShadowEvaluation(db, {
    asset: 'QQQ',
    evaluatedAt: '2026-08-01T14:00:00.000Z',
    ruleVersion: 'v0.2-mvp',
    diagnostic: diagnostic('WATCH'),
  })

  const columns = db.prepare('PRAGMA table_info(shadow_evaluations)').all() as unknown as Array<{ name: string }>
  assert.ok(columns.some((column) => column.name === 'evaluation_status'))
  assert.ok(columns.some((column) => column.name === 'error_code'))
  assert.equal(getLatestShadowState(db, 'QQQ', 'v0.2-mvp')?.stage, 'WATCH')
})
