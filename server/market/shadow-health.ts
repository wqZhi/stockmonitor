import type { ShadowSchedulerRun } from '../db/shadow-scheduler-log.ts'

interface ShadowWorkerHealthInput {
  readonly inSession: boolean
  readonly latest?: ShadowSchedulerRun
  readonly latestAgeSeconds?: number
  readonly staleRunCount: number
}

export function hasCompleteShadowSample(run: ShadowSchedulerRun | undefined): boolean {
  return run?.status === 'COMPLETED'
    && run.expectedEvaluations === 3
    && run.persistedEvaluations === run.expectedEvaluations
    && run.inputWatermark !== 'PENDING'
    && run.inputWatermark !== 'NOT_APPLICABLE'
}

export function isShadowWorkerHealthy(input: ShadowWorkerHealthInput): boolean {
  if (input.staleRunCount > 0) return false
  if (!input.inSession) return true
  const latestShowsLiveWorker = hasCompleteShadowSample(input.latest)
    || (input.latest?.status === 'SKIPPED'
      && input.latest.skipReason === 'NO_NEW_INPUT'
      && input.latest.inputWatermark !== 'PENDING'
      && input.latest.inputWatermark !== 'NOT_APPLICABLE')
  return latestShowsLiveWorker
    && input.latestAgeSeconds !== undefined
    && input.latestAgeSeconds <= 120
}
