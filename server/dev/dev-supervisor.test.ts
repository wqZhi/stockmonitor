import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createDevSupervisor,
  type ChildHandle,
  type DevChildName,
  type DevCommand,
} from './dev-supervisor.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function fakeChild(name: DevChildName) {
  const exit = deferred<number | null>()
  const signals: NodeJS.Signals[] = []
  const child: ChildHandle = {
    name,
    exited: exit.promise,
    kill: (signal) => { signals.push(signal) },
  }
  return { child, exit, signals }
}

const COMMANDS: Readonly<Record<DevChildName, DevCommand>> = {
  WEB: { command: 'node', args: ['vite.js'] },
  SHADOW: { command: 'node', args: ['shadow-worker.ts'] },
  OPPORTUNITY: { command: 'node', args: ['opportunity-worker.ts'] },
  HEALTH: { command: 'node', args: ['shadow-health.ts'] },
  REPORT: { command: 'node', args: ['shadow-report.ts'] },
  RESEARCH: { command: 'node', args: ['single-stock-research.ts'] },
  TREND: { command: 'node', args: ['opportunity-trend.ts'] },
  RADAR_CHECK: { command: 'node', args: ['radar-exit-check.ts'] },
  RADAR_RANK: { command: 'node', args: ['radar-rank.ts'] },
  ROTATION: { command: 'node', args: ['rotation-record.ts'] },
}
const OFF_HOURS_NOW = () => new Date('2026-08-02T12:00:00.000Z')

test('starts web and shadow exactly once and keeps web alive when shadow fails to spawn', async () => {
  const web = fakeChild('WEB')
  const spawned: DevChildName[] = []
  const warnings: string[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      spawned.push(name)
      if (name === 'SHADOW') throw new Error('missing credentials')
      return web.child
    },
    logger: { info: () => undefined, warn: (message) => warnings.push(message), error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })

  await supervisor.start()

  assert.deepEqual(spawned, ['WEB', 'SHADOW'])
  assert.equal(supervisor.isRunning(), true)
  assert.deepEqual(web.signals, [])
  assert.equal(warnings.length, 2)
  const stopping = supervisor.stop()
  web.exit.resolve(0)
  await stopping
})

test('restarts a failed shadow with backoff without stopping web', async () => {
  const web = fakeChild('WEB')
  const firstShadow = fakeChild('SHADOW')
  const secondShadow = fakeChild('SHADOW')
  const children = [firstShadow, secondShadow]
  const scheduled: Array<() => void> = []
  const spawned: DevChildName[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      spawned.push(name)
      if (name === 'WEB') return web.child
      return children.shift()?.child ?? secondShadow.child
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: (callback) => { scheduled.push(callback); return scheduled.length },
    clearTimeoutFn: () => undefined,
    shadowRestartDelaysMilliseconds: [1],
  })
  await supervisor.start()

  firstShadow.exit.resolve(1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(web.signals, [])
  assert.equal(scheduled.length, 1)
  scheduled[0]()
  assert.deepEqual(spawned, ['WEB', 'SHADOW', 'SHADOW'])

  const stopping = supervisor.stop()
  secondShadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

test('a web exit triggers unified shutdown while preserving a shadow exit as noncritical', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const fatalCodes: Array<number | null> = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => name === 'WEB' ? web.child : shadow.child,
    onWebExit: (code) => fatalCodes.push(code),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })
  await supervisor.start()

  web.exit.resolve(7)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(shadow.signals, ['SIGTERM'])
  shadow.exit.resolve(0)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(fatalCodes, [7])
})

test('runs health and report as non-overlapping noncritical one-shot commands', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const health = fakeChild('HEALTH')
  const report = fakeChild('REPORT')
  const research = fakeChild('RESEARCH')
  const spawned: Array<{ name: DevChildName; args: readonly string[] }> = []
  let now = new Date('2026-08-03T13:32:00.000Z')
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    spawn: (name, command) => {
      spawned.push({ name, args: command.args })
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      if (name === 'HEALTH') return health.child
      if (name === 'REPORT') return report.child
      return research.child
    },
    now: () => now,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })
  await supervisor.start()

  await supervisor.runMaintenance()
  await supervisor.runMaintenance()
  assert.equal(spawned.filter(({ name }) => name === 'HEALTH').length, 1)
  health.exit.resolve(2)
  await new Promise((resolve) => setImmediate(resolve))

  now = new Date('2026-08-03T20:20:00.000Z')
  await supervisor.runMaintenance()
  await supervisor.runMaintenance()
  const reports = spawned.filter(({ name }) => name === 'REPORT')
  assert.equal(reports.length, 1)
  assert.deepEqual(reports[0]?.args, ['shadow-report.ts', '--date=2026-08-03'])

  const stopping = supervisor.stop()
  report.exit.resolve(2)
  research.exit.resolve(0)
  shadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

// 价格趋势日更已停：913-session 验证的择时超额≈0，且那 20 只标的全是今天还活着的半导体，
// 生存偏差顺风仍无成绩。CLI 保留供随时回放，但不再每日调度。
test('价格趋势日更不再被调度，即使开关仍然打开', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const trend = fakeChild('TREND')
  const other = fakeChild('HEALTH')
  const spawned: Array<{ name: DevChildName; args: readonly string[] }> = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: () => new Date('2026-08-21T20:20:00.000Z'),
    trendEnabled: true,
    spawn: (name, command) => {
      spawned.push({ name, args: command.args })
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      if (name === 'TREND') return trend.child
      return other.child
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })
  await supervisor.start()
  await supervisor.runMaintenance()
  assert.deepEqual(spawned.filter(({ name }) => name === 'TREND'), [],
    'trendEnabled 为 true 也不应再拉起日更；停掉的是调度，不是开关')
  const stopping = supervisor.stop()
  trend.exit.resolve(0)
  other.exit.resolve(0)
  shadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

test('retries an insufficient report but preserves a final HOLD result', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const insufficient = fakeChild('REPORT')
  const finalHold = fakeChild('REPORT')
  const reports = [insufficient, finalHold]
  const research = fakeChild('RESEARCH')
  const rotation = fakeChild('ROTATION')
  let now = new Date('2026-08-03T20:20:00.000Z')
  let reportSpawns = 0
  let rotationSpawns = 0
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    spawn: (name) => {
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      if (name === 'RESEARCH') return research.child
      if (name === 'ROTATION') {
        rotationSpawns += 1
        return rotation.child
      }
      reportSpawns += 1
      return reports.shift()?.child ?? finalHold.child
    },
    now: () => now,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
  })
  await supervisor.start()
  insufficient.exit.resolve(3)
  await new Promise((resolve) => setImmediate(resolve))
  now = new Date('2026-08-03T20:25:00.000Z')
  await supervisor.runMaintenance()
  assert.equal(reportSpawns, 2)
  finalHold.exit.resolve(2)
  await new Promise((resolve) => setImmediate(resolve))
  now = new Date('2026-08-03T20:30:00.000Z')
  await supervisor.runMaintenance()
  assert.equal(reportSpawns, 2)
  assert.equal(rotationSpawns, 1, '行业轮动账本跟随收盘后窗口，且不受雷达开关控制')

  const stopping = supervisor.stop()
  rotation.exit.resolve(0)
  research.exit.resolve(0)
  shadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

test('stop is idempotent and terminates both long-lived children', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => name === 'WEB' ? web.child : shadow.child,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })
  await supervisor.start()

  const first = supervisor.stop()
  const second = supervisor.stop()
  web.exit.resolve(0)
  shadow.exit.resolve(0)
  await Promise.all([first, second])

  assert.deepEqual(web.signals, ['SIGTERM'])
  assert.deepEqual(shadow.signals, ['SIGTERM'])
  assert.equal(supervisor.isRunning(), false)
})

test('start is idempotent and maintenance is a no-op before start or after stop', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const spawned: DevChildName[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      spawned.push(name)
      return name === 'WEB' ? web.child : shadow.child
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })

  await supervisor.runMaintenance()
  await supervisor.start()
  await supervisor.start()
  assert.deepEqual(spawned, ['WEB', 'SHADOW'])

  const stopping = supervisor.stop()
  web.exit.resolve(0)
  shadow.exit.resolve(0)
  await stopping
  await supervisor.runMaintenance()
  assert.deepEqual(spawned, ['WEB', 'SHADOW'])
})

test('a web spawn failure rejects startup without trying to start shadow', async () => {
  const spawned: DevChildName[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      spawned.push(name)
      throw new Error('vite missing')
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  })

  await assert.rejects(supervisor.start(), /vite missing/)
  assert.deepEqual(spawned, ['WEB'])
  assert.equal(supervisor.isRunning(), false)
  await supervisor.stop()
})

test('a failed maintenance spawn only warns and does not stop web', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const warnings: string[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    spawn: (name) => {
      if (name === 'HEALTH') throw new Error('health unavailable')
      return name === 'WEB' ? web.child : shadow.child
    },
    now: () => new Date('2026-08-03T13:32:00.000Z'),
    logger: { info: () => undefined, warn: (message) => warnings.push(message), error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })

  await supervisor.start()
  assert.equal(supervisor.isRunning(), true)
  assert.equal(warnings.some((message) => message.includes('HEALTH')), true)
  assert.deepEqual(web.signals, [])

  const stopping = supervisor.stop()
  web.exit.resolve(0)
  shadow.exit.resolve(0)
  await stopping
})

test('stop cancels a pending shadow restart and prevents further spawns', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const callbacks: Array<() => void> = []
  const cleared: unknown[] = []
  const spawned: DevChildName[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      spawned.push(name)
      return name === 'WEB' ? web.child : shadow.child
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 10,
    clearIntervalFn: () => undefined,
    setTimeoutFn: (callback) => { callbacks.push(callback); return 20 + callbacks.length },
    clearTimeoutFn: (handle) => { cleared.push(handle) },
  })
  await supervisor.start()
  shadow.exit.resolve(1)
  await new Promise((resolve) => setImmediate(resolve))

  const stopping = supervisor.stop()
  web.exit.resolve(0)
  await stopping
  callbacks[0]?.()

  assert.equal(cleared.includes(21), true)
  assert.deepEqual(spawned, ['WEB', 'SHADOW'])
})

test('force kills a child that ignores the graceful shutdown deadline', async () => {
  const webExit = deferred<number | null>()
  const shadowExit = deferred<number | null>()
  const webSignals: NodeJS.Signals[] = []
  const shadowSignals: NodeJS.Signals[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => ({
      name,
      exited: name === 'WEB' ? webExit.promise : shadowExit.promise,
      kill: (signal) => {
        const signals = name === 'WEB' ? webSignals : shadowSignals
        signals.push(signal)
        if (signal === 'SIGKILL') {
          if (name === 'WEB') webExit.resolve(null)
          else shadowExit.resolve(null)
        }
      },
    }),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: (callback) => { queueMicrotask(callback); return 2 },
    clearTimeoutFn: () => undefined,
    shutdownGraceMilliseconds: 1,
  })
  await supervisor.start()
  await supervisor.stop()

  assert.deepEqual(webSignals, ['SIGTERM', 'SIGKILL'])
  assert.deepEqual(shadowSignals, ['SIGTERM', 'SIGKILL'])
})

test('default runtime dependencies remain safe when shadow exits by signal', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const messages: string[] = []
  const originalWarn = console.warn
  console.warn = (message?: unknown) => { messages.push(String(message)) }
  try {
    const supervisor = createDevSupervisor({
      commands: COMMANDS,
      now: OFF_HOURS_NOW,
      spawn: (name) => name === 'WEB' ? web.child : shadow.child,
      shadowRestartDelaysMilliseconds: [],
    })
    await supervisor.start()
    shadow.exit.resolve(null)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(messages.some((message) => message.includes('code=signal')), true)

    const stopping = supervisor.stop()
    web.exit.resolve(0)
    await stopping
  } finally {
    console.warn = originalWarn
  }
})

test('sanitizes a non-Error shadow startup failure without affecting web', async () => {
  const web = fakeChild('WEB')
  const warnings: string[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      if (name === 'SHADOW') throw 'opaque failure'
      return web.child
    },
    logger: { info: () => undefined, warn: (message) => warnings.push(message), error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => undefined,
    clearTimeoutFn: () => undefined,
    shadowRestartDelaysMilliseconds: [1],
  })
  await supervisor.start()
  assert.equal(warnings.some((message) => message.includes('UNKNOWN_ERROR')), true)

  const stopping = supervisor.stop()
  web.exit.resolve(0)
  await stopping
})

test('a shadow process that survives the stability window resets the consecutive restart budget', async () => {
  const web = fakeChild('WEB')
  const first = fakeChild('SHADOW')
  const stable = fakeChild('SHADOW')
  const replacement = fakeChild('SHADOW')
  const shadows = [first, stable, replacement]
  const callbacks: Array<() => void> = []
  const delays: number[] = []
  let now = new Date('2026-08-03T13:00:00.000Z')
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    spawn: (name) => name === 'WEB' ? web.child : (shadows.shift()?.child ?? fakeChild(name).child),
    now: () => now,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: (callback, delay) => { callbacks.push(callback); delays.push(delay); return callbacks.length },
    clearTimeoutFn: () => undefined,
    shadowRestartDelaysMilliseconds: [1, 10],
    shadowStableResetMilliseconds: 5 * 60_000,
  })
  await supervisor.start()

  first.exit.resolve(1)
  await new Promise((resolve) => setImmediate(resolve))
  callbacks.shift()?.()

  now = new Date('2026-08-03T13:06:00.000Z')
  stable.exit.resolve(1)
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(delays.slice(0, 2), [1, 1])
  const stopping = supervisor.stop()
  web.exit.resolve(0)
  await stopping
})

test('retries an automatic report when the report process fails to spawn', async () => {
  const web = fakeChild('WEB')
  const other = fakeChild('ROTATION')
  const shadow = fakeChild('SHADOW')
  const report = fakeChild('REPORT')
  const research = fakeChild('RESEARCH')
  let reportAttempts = 0
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    spawn: (name) => {
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      if (name === 'REPORT') {
        reportAttempts += 1
        if (reportAttempts === 1) throw new Error('temporary database lock')
        return report.child
      }
      if (name === 'RESEARCH') return research.child
      return other.child
    },
    now: () => new Date('2026-08-03T20:20:00.000Z'),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })
  await supervisor.start()
  await supervisor.runMaintenance()
  assert.equal(reportAttempts, 2)

  const stopping = supervisor.stop()
  report.exit.resolve(0)
  research.exit.resolve(0)
  shadow.exit.resolve(0)
  other.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

test('runs daily research once with the due NYSE date and retries after an operational failure', async () => {
  const web = fakeChild('WEB')
  const other = fakeChild('ROTATION')
  const shadow = fakeChild('SHADOW')
  const report = fakeChild('REPORT')
  const failedResearch = fakeChild('RESEARCH')
  const retriedResearch = fakeChild('RESEARCH')
  const researches = [failedResearch, retriedResearch]
  const spawned: Array<{ name: DevChildName; args: readonly string[] }> = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    spawn: (name, command) => {
      spawned.push({ name, args: command.args })
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      if (name === 'REPORT') return report.child
      if (name === 'RESEARCH') return researches.shift()?.child ?? retriedResearch.child
      return other.child
    },
    now: () => new Date('2026-08-14T20:20:00.000Z'),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })

  await supervisor.start()
  assert.deepEqual(spawned.filter(({ name }) => name === 'RESEARCH').map(({ args }) => args), [
    ['single-stock-research.ts', '--date=2026-08-14'],
  ])
  failedResearch.exit.resolve(1)
  await new Promise((resolve) => setImmediate(resolve))
  await supervisor.runMaintenance()
  assert.equal(spawned.filter(({ name }) => name === 'RESEARCH').length, 2)

  const stopping = supervisor.stop()
  retriedResearch.exit.resolve(0)
  report.exit.resolve(0)
  shadow.exit.resolve(0)
  other.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

test('research feature flag disables the automatic one-shot without affecting web, shadow, or reports', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const report = fakeChild('REPORT')
  const spawned: DevChildName[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    researchEnabled: false,
    spawn: (name) => {
      spawned.push(name)
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      return report.child
    },
    now: () => new Date('2026-08-14T20:20:00.000Z'),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
  })
  await supervisor.start()
  assert.equal(spawned.includes('REPORT'), true)
  assert.equal(spawned.includes('RESEARCH'), false)
  const stopping = supervisor.stop()
  report.exit.resolve(0)
  shadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})

// SEC 临床管线已按 Phase 1 停止条件关闭（见 docs/plans/opportunity-radar-phase-1-feasibility-decision.md）：
// 2,965 份 filing 产出 0 条候选，exhibit_url 全 NULL，实盘路径从未解析过 Exhibit 99.1。
test('SEC 临床 worker 不再被托管，即使机会雷达开关仍然打开', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const firstRadar = fakeChild('OPPORTUNITY')
  const secondRadar = fakeChild('OPPORTUNITY')
  const radars = [firstRadar, secondRadar]
  const spawned: DevChildName[] = []
  let restart: (() => void) | undefined
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    opportunityEnabled: true,
    spawn: (name) => {
      spawned.push(name)
      if (name === 'WEB') return web.child
      if (name === 'SHADOW') return shadow.child
      return radars.shift()?.child ?? secondRadar.child
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: (callback) => { restart = callback; return 2 },
    clearTimeoutFn: () => undefined,
  })

  await supervisor.start()
  assert.deepEqual(spawned, ['WEB', 'SHADOW'],
    '机会雷达开关打开也不应拉起 SEC 轮询；引擎与数据保留，重开需要新的 decision 记录')

  void firstRadar
  void restart

  const stopping = supervisor.stop()
  shadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
  assert.deepEqual(secondRadar.signals, [], '从未拉起的子进程不该收到停止信号')
})

test('leaves the opportunity worker unspawned when the radar flag is off', async () => {
  const web = fakeChild('WEB')
  const shadow = fakeChild('SHADOW')
  const spawned: DevChildName[] = []
  const supervisor = createDevSupervisor({
    commands: COMMANDS,
    now: OFF_HOURS_NOW,
    spawn: (name) => {
      spawned.push(name)
      return name === 'WEB' ? web.child : shadow.child
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => undefined,
  })

  await supervisor.start()
  assert.deepEqual(spawned, ['WEB', 'SHADOW'])

  const stopping = supervisor.stop()
  shadow.exit.resolve(0)
  web.exit.resolve(0)
  await stopping
})
