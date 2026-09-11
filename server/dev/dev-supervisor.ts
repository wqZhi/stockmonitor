import { planShadowAutomation, type ShadowAutomationState } from './shadow-automation.ts'

export type DevChildName = 'WEB' | 'SHADOW' | 'OPPORTUNITY' | 'HEALTH' | 'REPORT' | 'RESEARCH' | 'TREND'

/** Long-running children supervised with restart backoff; both are noncritical bypasses. */
type ResidentName = 'SHADOW' | 'OPPORTUNITY'

export interface DevCommand {
  readonly command: string
  readonly args: readonly string[]
}

export interface ChildHandle {
  readonly name: DevChildName
  readonly exited: Promise<number | null>
  readonly kill: (signal: NodeJS.Signals) => void
}

interface DevLogger {
  readonly info: (message: string) => void
  readonly warn: (message: string) => void
  readonly error: (message: string) => void
}

interface DevSupervisorDependencies {
  readonly commands: Readonly<Record<DevChildName, DevCommand>>
  readonly spawn: (name: DevChildName, command: DevCommand) => ChildHandle
  readonly now?: () => Date
  readonly logger?: DevLogger
  readonly onWebExit?: (code: number | null) => void
  readonly setIntervalFn?: (callback: () => void, delay: number) => unknown
  readonly clearIntervalFn?: (handle: unknown) => void
  readonly setTimeoutFn?: (callback: () => void, delay: number) => unknown
  readonly clearTimeoutFn?: (handle: unknown) => void
  readonly maintenanceIntervalMilliseconds?: number
  readonly shutdownGraceMilliseconds?: number
  readonly shadowRestartDelaysMilliseconds?: readonly number[]
  readonly shadowStableResetMilliseconds?: number
  readonly researchEnabled?: boolean
  readonly trendEnabled?: boolean
  readonly opportunityEnabled?: boolean
}

export interface DevSupervisor {
  readonly start: () => Promise<void>
  readonly stop: () => Promise<void>
  readonly isRunning: () => boolean
  readonly runMaintenance: () => Promise<void>
}

interface TrackedChild {
  readonly handle: ChildHandle
  settled: boolean
}

const RESIDENT_LABELS: Readonly<Record<ResidentName, string>> = Object.freeze({
  SHADOW: 'Shadow Worker',
  OPPORTUNITY: '机会雷达 Worker',
})

const DEFAULT_LOGGER: DevLogger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
}

export function createDevSupervisor(dependencies: DevSupervisorDependencies): DevSupervisor {
  const now = dependencies.now ?? (() => new Date())
  const logger = dependencies.logger ?? DEFAULT_LOGGER
  const setIntervalFn = dependencies.setIntervalFn
    ?? ((callback: () => void, delay: number) => setInterval(callback, delay))
  const clearIntervalFn = dependencies.clearIntervalFn
    ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>))
  const setTimeoutFn = dependencies.setTimeoutFn
    ?? ((callback: () => void, delay: number) => setTimeout(callback, delay))
  const clearTimeoutFn = dependencies.clearTimeoutFn
    ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const maintenanceInterval = dependencies.maintenanceIntervalMilliseconds ?? 60_000
  // Match the worker lease horizon so a normal in-flight provider cycle gets a
  // meaningful chance to settle. This is a shutdown grace, not a provider SLA;
  // provider requests still need their own bounded deadline.
  const shutdownGrace = dependencies.shutdownGraceMilliseconds ?? 120_000
  const restartDelays = dependencies.shadowRestartDelaysMilliseconds ?? [5_000, 30_000, 120_000]
  const shadowStableReset = dependencies.shadowStableResetMilliseconds ?? 5 * 60_000

  let running = false
  let stopping: Promise<void> | undefined
  let web: TrackedChild | undefined
  let maintenanceTimer: unknown
  let automationState: ShadowAutomationState = { reportedDates: [] }
  const oneShots = new Map<DevChildName, TrackedChild>()

  const track = (handle: ChildHandle): TrackedChild => {
    const tracked = { handle, settled: false }
    void handle.exited.finally(() => { tracked.settled = true })
    return tracked
  }

  const spawnTracked = (name: DevChildName, command = dependencies.commands[name]): TrackedChild =>
    track(dependencies.spawn(name, command))

  const createResident = (name: ResidentName) => {
    const label = RESIDENT_LABELS[name]
    let child: TrackedChild | undefined
    let restartTimer: unknown
    let restartAttempt = 0

    const scheduleRestart = () => {
      if (!running || restartTimer !== undefined || restartAttempt >= restartDelays.length) return
      const delay = restartDelays[restartAttempt] ?? restartDelays.at(-1) ?? 0
      restartAttempt += 1
      logger.warn(`[dev] ${label} 已停止；${Math.ceil(delay / 1_000)} 秒后尝试重启，Web 继续运行。`)
      restartTimer = setTimeoutFn(() => {
        restartTimer = undefined
        start()
      }, delay)
    }

    const start = () => {
      if (!running || child && !child.settled) return
      try {
        const startedAt = now().getTime()
        const candidate = spawnTracked(name)
        child = candidate
        void candidate.handle.exited.then((code) => {
          if (child === candidate) child = undefined
          if (!running) return
          if (now().getTime() - startedAt >= shadowStableReset) restartAttempt = 0
          logger.warn(`[dev] ${label} 退出（code=${code ?? 'signal'}），不会影响 Web 或正式信号。`)
          scheduleRestart()
        })
      } catch (error) {
        logger.warn(`[dev] ${label} 启动失败：${errorMessage(error)}；Web 继续运行。`)
        scheduleRestart()
      }
    }

    return {
      start,
      current: () => child,
      clear: () => { child = undefined },
      cancelRestart: () => {
        if (restartTimer !== undefined) clearTimeoutFn(restartTimer)
        restartTimer = undefined
      },
    }
  }

  const residents = [
    createResident('SHADOW'),
    ...(dependencies.opportunityEnabled === true ? [createResident('OPPORTUNITY')] : []),
  ]

  const runOneShot = (
    name: 'HEALTH' | 'REPORT' | 'RESEARCH' | 'TREND',
    command: DevCommand,
    onOperationalFailure?: () => void,
  ) => {
    if (!running || oneShots.has(name)) return
    try {
      const child = spawnTracked(name, command)
      oneShots.set(name, child)
      void child.handle.exited.then((code) => {
        if (oneShots.get(name) === child) oneShots.delete(name)
        if (code !== 0) logger.warn(`[dev] ${name} 检查返回 code=${code ?? 'signal'}；Web 继续运行。`)
        // exit 2 is a final conservative HOLD. exit 3 means evidence is still
        // settling and should be retried by a later maintenance pass.
        if (code !== 0 && code !== 2) onOperationalFailure?.()
      })
    } catch (error) {
      logger.warn(`[dev] ${name} 检查启动失败：${errorMessage(error)}；Web 继续运行。`)
      onOperationalFailure?.()
    }
  }

  const runMaintenance = async () => {
    if (!running) return
    const plan = planShadowAutomation(now(), automationState)
    automationState = plan.state
    if (plan.runHealth) runOneShot('HEALTH', dependencies.commands.HEALTH)
    if (plan.reportDate) {
      const reportDate = plan.reportDate
      runOneShot('REPORT', {
        ...dependencies.commands.REPORT,
        args: Object.freeze([...dependencies.commands.REPORT.args, `--date=${reportDate}`]),
      }, () => {
        automationState = Object.freeze({
          ...automationState,
          reportedDates: Object.freeze(automationState.reportedDates.filter((date) => date !== reportDate)),
        })
      })
    }
    if (plan.researchDate && dependencies.researchEnabled !== false) {
      const researchDate = plan.researchDate
      runOneShot('RESEARCH', {
        ...dependencies.commands.RESEARCH,
        args: Object.freeze([...dependencies.commands.RESEARCH.args, `--date=${researchDate}`]),
      }, () => {
        automationState = Object.freeze({
          ...automationState,
          researchedDates: Object.freeze((automationState.researchedDates ?? []).filter((date) => date !== researchDate)),
        })
      })
    }
    if (plan.researchDate && dependencies.trendEnabled === true) {
      const trendDate = plan.researchDate
      runOneShot('TREND', {
        ...dependencies.commands.TREND,
        args: Object.freeze([...dependencies.commands.TREND.args, `--date=${trendDate}`]),
      }, () => {
        automationState = Object.freeze({
          ...automationState,
          researchedDates: Object.freeze((automationState.researchedDates ?? []).filter((date) => date !== trendDate)),
        })
      })
    }
  }

  const stopChild = async (child: TrackedChild | undefined) => {
    if (!child || child.settled) return
    child.handle.kill('SIGTERM')
    let timeoutHandle: unknown
    const timedOut = await Promise.race([
      child.handle.exited.then(() => false),
      new Promise<boolean>((resolve) => {
        timeoutHandle = setTimeoutFn(() => resolve(true), shutdownGrace)
      }),
    ])
    if (timeoutHandle !== undefined) clearTimeoutFn(timeoutHandle)
    if (timedOut && !child.settled) {
      logger.warn(`[dev] ${child.handle.name} 未在宽限期内退出，发送 SIGKILL。`)
      child.handle.kill('SIGKILL')
      await child.handle.exited
    }
  }

  const stop = async () => {
    if (stopping) return stopping
    stopping = (async () => {
      if (!running && !web && residents.every((resident) => !resident.current()) && oneShots.size === 0) return
      running = false
      if (maintenanceTimer !== undefined) clearIntervalFn(maintenanceTimer)
      maintenanceTimer = undefined
      for (const resident of residents) resident.cancelRestart()
      const children = [...residents.map((resident) => resident.current()), ...oneShots.values(), web]
      await Promise.all(children.map(stopChild))
      for (const resident of residents) resident.clear()
      web = undefined
      oneShots.clear()
    })()
    try {
      await stopping
    } finally {
      stopping = undefined
    }
  }

  const start = async () => {
    if (running) return
    running = true
    try {
      const webChild = spawnTracked('WEB')
      web = webChild
      void webChild.handle.exited.then((code) => {
        if (!running) return
        logger.error(`[dev] Web 主服务退出（code=${code ?? 'signal'}），正在关闭后台任务。`)
        void stop().then(() => dependencies.onWebExit?.(code))
      })
      for (const resident of residents) resident.start()
      maintenanceTimer = setIntervalFn(() => { void runMaintenance() }, maintenanceInterval)
      await runMaintenance()
    } catch (error) {
      running = false
      await stop()
      throw error
    }
  }

  return { start, stop, isRunning: () => running, runMaintenance }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'UNKNOWN_ERROR'
}
