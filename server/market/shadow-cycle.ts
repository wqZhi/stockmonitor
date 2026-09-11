import type { DatabaseSync } from 'node:sqlite'

import { publishShadowSchedulerBatch } from '../db/shadow-scheduler-batch.ts'
import type { RecordShadowEvaluationInput } from '../db/shadow-log.ts'
import {
  claimShadowSchedulerRun,
  failShadowSchedulerRun,
  getLatestCompletedInputWatermark,
  skipShadowSchedulerRun,
  type ShadowSchedulerLeaseToken,
  type ShadowSchedulerSkipReason,
} from '../db/shadow-scheduler-log.ts'
import { getNyseSessionWindow, getNyseTradingDay } from './nyse-calendar.ts'
import type { ShadowSchedulerCycleResult } from './shadow-scheduler.ts'

export interface ShadowCollectionResult {
  readonly evaluations: readonly RecordShadowEvaluationInput[]
  readonly inputWatermark: string
}

interface ShadowSchedulerCycleDependencies {
  readonly db: DatabaseSync
  readonly scheduledAt: Date
  readonly ruleVersion: string
  readonly leaseToken: ShadowSchedulerLeaseToken
  readonly collect: () => Promise<ShadowCollectionResult>
  readonly now?: () => Date
}

const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function skipReason(scheduledAt: Date): ShadowSchedulerSkipReason | undefined {
  const date = NEW_YORK_DATE.format(scheduledAt)
  const day = getNyseTradingDay(date)
  if (day.status === 'UNKNOWN') return 'CALENDAR_UNKNOWN'
  if (day.status === 'CLOSED') return 'MARKET_CLOSED'
  const window = getNyseSessionWindow(date)
  if (!window) return 'CALENDAR_UNKNOWN'
  const timestamp = scheduledAt.getTime()
  return timestamp < Date.parse(window.openAt) || timestamp >= Date.parse(window.closeAt)
    ? 'OUTSIDE_SESSION'
    : undefined
}

export async function runShadowSchedulerCycle(
  dependencies: ShadowSchedulerCycleDependencies,
): Promise<ShadowSchedulerCycleResult> {
  const now = dependencies.now ?? (() => new Date())
  const cycleKey = dependencies.scheduledAt.toISOString()
  const startedAt = now().toISOString()
  const reason = skipReason(dependencies.scheduledAt)
  if (reason) return { status: 'SKIPPED', reason }
  const claim = claimShadowSchedulerRun(dependencies.db, {
    cycleKey,
    scheduledAt: cycleKey,
    startedAt,
    expectedEvaluations: 3,
    ruleVersion: dependencies.ruleVersion,
    inputWatermark: 'PENDING',
    leaseToken: dependencies.leaseToken,
  })
  if (!claim.claimed) {
    return claim.run
      ? { status: 'SKIPPED', reason: 'ALREADY_CLAIMED' }
      : { status: 'FAILED', reason: 'LEASE_LOST' }
  }

  try {
    const result = await dependencies.collect()
    if (getLatestCompletedInputWatermark(dependencies.db, dependencies.ruleVersion) === result.inputWatermark) {
      const skipped = skipShadowSchedulerRun(dependencies.db, {
        cycleKey,
        completedAt: now().toISOString(),
        reason: 'NO_NEW_INPUT',
        inputWatermark: result.inputWatermark,
        leaseToken: dependencies.leaseToken,
      })
      return skipped
        ? { status: 'SKIPPED', reason: 'NO_NEW_INPUT' }
        : { status: 'FAILED', reason: 'LEASE_LOST' }
    }
    const published = publishShadowSchedulerBatch(dependencies.db, {
      cycleKey,
      completedAt: now().toISOString(),
      inputWatermark: result.inputWatermark,
      leaseToken: dependencies.leaseToken,
      evaluations: result.evaluations,
    })
    return published.published
      ? { status: 'SUCCEEDED' }
      : {
          status: 'FAILED',
          reason: published.reason === 'RUN_NOT_CLAIMED' ? 'LEASE_LOST' : published.reason,
        }
  } catch {
    const failed = failShadowSchedulerRun(dependencies.db, {
      cycleKey,
      completedAt: now().toISOString(),
      persistedEvaluations: 0,
      sanitizedError: 'SHADOW_SAMPLE_FAILED',
      leaseToken: dependencies.leaseToken,
    })
    return failed ? { status: 'FAILED' } : { status: 'FAILED', reason: 'LEASE_LOST' }
  }
}
