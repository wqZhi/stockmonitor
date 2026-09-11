export interface ShadowSchedulerCycleResult {
  readonly status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED'
  readonly reason?: string
}

export interface ShadowScheduler {
  readonly tick: (scheduledAt: Date) => Promise<ShadowSchedulerCycleResult>
  readonly start: () => void
  readonly stop: () => Promise<void>
  readonly isRunning: () => boolean
}

interface ShadowSchedulerDependencies {
  readonly runCycle: (scheduledAt: Date) => Promise<ShadowSchedulerCycleResult>
  readonly intervalMilliseconds?: number
  readonly now?: () => Date
  readonly setTimeoutFn?: (callback: () => void, delay: number) => unknown
  readonly clearTimeoutFn?: (handle: unknown) => void
}

export function createShadowScheduler(
  dependencies: ShadowSchedulerDependencies,
): ShadowScheduler {
  const intervalMilliseconds = dependencies.intervalMilliseconds ?? 60_000
  const now = dependencies.now ?? (() => new Date())
  const setTimeoutFn = dependencies.setTimeoutFn
    ?? ((callback: () => void, delay: number) => setTimeout(callback, delay))
  const clearTimeoutFn = dependencies.clearTimeoutFn
    ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let running = false
  let timer: unknown
  let inFlight: Promise<ShadowSchedulerCycleResult> | undefined

  const tick = async (scheduledAt: Date): Promise<ShadowSchedulerCycleResult> => {
    if (inFlight) return { status: 'SKIPPED', reason: 'PREVIOUS_RUN_ACTIVE' }
    const cycle = Promise.resolve().then(() => dependencies.runCycle(scheduledAt))
    inFlight = cycle
    try {
      return await cycle
    } finally {
      if (inFlight === cycle) inFlight = undefined
    }
  }

  const scheduleNext = () => {
    if (!running) return
    const current = now()
    const remainder = current.getTime() % intervalMilliseconds
    const delay = remainder === 0 ? intervalMilliseconds : intervalMilliseconds - remainder
    const scheduledFor = new Date(current.getTime() + delay)
    timer = setTimeoutFn(() => {
      if (!running) return
      void tick(scheduledFor)
        .catch(() => undefined)
        .finally(scheduleNext)
    }, delay)
  }

  return {
    tick,
    start: () => {
      if (running) return
      running = true
      scheduleNext()
    },
    stop: async () => {
      if (!running) return
      running = false
      if (timer !== undefined) clearTimeoutFn(timer)
      timer = undefined
      if (inFlight) await inFlight.catch(() => undefined)
    },
    isRunning: () => running,
  }
}
