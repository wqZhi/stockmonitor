import type { DatabaseSync } from 'node:sqlite'

import type { RuleConfig } from '../config/rules.ts'
import {
  claimShadowSchedulerLease,
  heartbeatShadowSchedulerLease,
  heartbeatShadowSchedulerRun,
  releaseShadowSchedulerLease,
  type ShadowSchedulerLeaseToken,
} from '../db/shadow-scheduler-log.ts'
import type { ShadowEvaluationCollection } from './shadow-collector.ts'
import { runShadowSchedulerCycle } from './shadow-cycle.ts'
import {
  createShadowScheduler,
  type ShadowScheduler,
  type ShadowSchedulerCycleResult,
} from './shadow-scheduler.ts'

interface ShadowWorkerDependencies {
  readonly db: DatabaseSync
  readonly ownerId: string
  readonly loadRules: () => RuleConfig
  readonly collect: (evaluatedAt: Date, rules: RuleConfig) => Promise<ShadowEvaluationCollection>
  readonly now?: () => Date
  readonly leaseDurationMilliseconds?: number
  readonly heartbeatMilliseconds?: number
  readonly createScheduler?: (input: {
    readonly runCycle: (scheduledAt: Date) => Promise<ShadowSchedulerCycleResult>
  }) => ShadowScheduler
  readonly setTimeoutFn?: (callback: () => void, delay: number) => unknown
  readonly clearTimeoutFn?: (handle: unknown) => void
  readonly onFatal?: (code: 'LEASE_LOST') => void
}

export interface ShadowWorker {
  readonly start: () => Promise<boolean>
  readonly stop: () => Promise<void>
  readonly isRunning: () => boolean
}

export function createShadowWorker(dependencies: ShadowWorkerDependencies): ShadowWorker {
  const now = dependencies.now ?? (() => new Date())
  const leaseDurationMilliseconds = dependencies.leaseDurationMilliseconds ?? 120_000
  const heartbeatMilliseconds = dependencies.heartbeatMilliseconds ?? 30_000
  const createScheduler = dependencies.createScheduler ?? ((input) => createShadowScheduler(input))
  const setTimeoutFn = dependencies.setTimeoutFn
    ?? ((callback: () => void, delay: number) => setTimeout(callback, delay))
  const clearTimeoutFn = dependencies.clearTimeoutFn
    ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let running = false
  let stopping: Promise<void> | undefined
  let leaseToken: ShadowSchedulerLeaseToken | undefined
  let renewalTimer: unknown
  let activeCycleKey: string | undefined
  let scheduler: ShadowScheduler | undefined

  const scheduleRenewal = () => {
    if (!running) return
    renewalTimer = setTimeoutFn(() => {
      if (!running || !leaseToken) return
      const heartbeatAt = now()
      const expiresAt = new Date(heartbeatAt.getTime() + leaseDurationMilliseconds)
      const renewed = heartbeatShadowSchedulerLease(dependencies.db, {
        leaseToken,
        heartbeatAt: heartbeatAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      })
      if (renewed && activeCycleKey) {
        heartbeatShadowSchedulerRun(dependencies.db, {
          cycleKey: activeCycleKey,
          heartbeatAt: heartbeatAt.toISOString(),
          leaseToken,
        })
      }
      if (!renewed) {
        try {
          dependencies.onFatal?.('LEASE_LOST')
        } catch {
          // Fatal notification must never prevent the fail-closed stop path.
        }
        void stop()
        return
      }
      scheduleRenewal()
    }, heartbeatMilliseconds)
  }

  const stop = async (): Promise<void> => {
    if (stopping) return stopping
    stopping = (async () => {
      if (!running && !leaseToken) return
      running = false
      if (renewalTimer !== undefined) clearTimeoutFn(renewalTimer)
      renewalTimer = undefined
      await scheduler?.stop()
      if (leaseToken) releaseShadowSchedulerLease(dependencies.db, leaseToken)
      leaseToken = undefined
      scheduler = undefined
    })()
    try {
      await stopping
    } finally {
      stopping = undefined
    }
  }

  const start = async (): Promise<boolean> => {
    if (running) return true
    const acquiredAt = now()
    const lease = claimShadowSchedulerLease(dependencies.db, {
      ownerId: dependencies.ownerId,
      now: acquiredAt.toISOString(),
      expiresAt: new Date(acquiredAt.getTime() + leaseDurationMilliseconds).toISOString(),
    })
    if (!lease.claimed) return false
    leaseToken = lease.token
    scheduler = createScheduler({
      runCycle: async (scheduledAt) => {
        if (!running || !leaseToken) return { status: 'FAILED', reason: 'LEASE_LOST' }
        const rules = dependencies.loadRules()
        activeCycleKey = scheduledAt.toISOString()
        try {
          return await runShadowSchedulerCycle({
            db: dependencies.db,
            scheduledAt,
            ruleVersion: rules.ruleVersion,
            leaseToken,
            collect: () => dependencies.collect(scheduledAt, rules),
            now,
          })
        } finally {
          activeCycleKey = undefined
        }
      },
    })
    running = true
    scheduler.start()
    scheduleRenewal()
    return true
  }

  return { start, stop, isRunning: () => running }
}
