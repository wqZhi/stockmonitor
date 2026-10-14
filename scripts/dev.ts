import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  createDevSupervisor,
  type ChildHandle,
  type DevChildName,
  type DevCommand,
} from '../server/dev/dev-supervisor.ts'

try {
  process.loadEnvFile?.('.env')
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
}

const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url))
const VITE_ENTRY = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url))
const SHADOW_WORKER_ENTRY = fileURLToPath(new URL('./shadow-worker.ts', import.meta.url))
const SHADOW_HEALTH_ENTRY = fileURLToPath(new URL('./shadow-health.ts', import.meta.url))
const SHADOW_REPORT_ENTRY = fileURLToPath(new URL('./shadow-canary-report.ts', import.meta.url))
const SINGLE_STOCK_RESEARCH_ENTRY = fileURLToPath(new URL('./single-stock-research.ts', import.meta.url))
const OPPORTUNITY_TREND_ENTRY = fileURLToPath(new URL('./opportunity-trend.ts', import.meta.url))
const OPPORTUNITY_WORKER_ENTRY = fileURLToPath(new URL('./opportunity-worker.ts', import.meta.url))
const RADAR_EXIT_CHECK_ENTRY = fileURLToPath(new URL('./radar-exit-check.ts', import.meta.url))
const RADAR_RANK_ENTRY = fileURLToPath(new URL('./radar-rank.ts', import.meta.url))
const ROTATION_ENTRY = fileURLToPath(new URL('./rotation-record.ts', import.meta.url))

const commands: Readonly<Record<DevChildName, DevCommand>> = Object.freeze({
  WEB: Object.freeze({ command: process.execPath, args: Object.freeze([VITE_ENTRY]) }),
  SHADOW: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', SHADOW_WORKER_ENTRY]),
  }),
  OPPORTUNITY: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', OPPORTUNITY_WORKER_ENTRY]),
  }),
  HEALTH: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', SHADOW_HEALTH_ENTRY]),
  }),
  REPORT: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', SHADOW_REPORT_ENTRY]),
  }),
  RESEARCH: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', SINGLE_STOCK_RESEARCH_ENTRY]),
  }),
  TREND: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', OPPORTUNITY_TREND_ENTRY]),
  }),
  RADAR_CHECK: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', RADAR_EXIT_CHECK_ENTRY]),
  }),
  RADAR_RANK: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', RADAR_RANK_ENTRY]),
  }),
  ROTATION: Object.freeze({
    command: process.execPath,
    args: Object.freeze(['--import', 'tsx', ROTATION_ENTRY]),
  }),
})

function spawnChild(name: DevChildName, command: DevCommand): ChildHandle {
  const child = spawn(command.command, [...command.args], {
    cwd: PROJECT_ROOT,
    env: process.env,
    shell: false,
    stdio: 'inherit',
  })
  const exited = new Promise<number | null>((resolve) => {
    let resolved = false
    const finish = (code: number | null) => {
      if (resolved) return
      resolved = true
      resolve(code)
    }
    child.once('exit', (code) => finish(code))
    child.once('error', (error) => {
      console.error(`[dev] ${name} 子进程错误：${error.message}`)
      finish(1)
    })
  })
  return {
    name,
    exited,
    kill: (signal) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    },
  }
}

// Same flag that gates the radar API and UI, so the worker never runs headless.
const opportunityEnabled = process.env.ENABLE_OPPORTUNITY_RADAR === 'true'

const supervisor = createDevSupervisor({
  commands,
  spawn: spawnChild,
  researchEnabled: process.env.ENABLE_SINGLE_STOCK_RESEARCH !== 'false',
  trendEnabled: process.env.ENABLE_OPPORTUNITY_TREND === 'true',
  opportunityEnabled,
  onWebExit: (code) => { process.exitCode = code ?? 1 },
})

let shutdownRequested = false
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shutdownRequested) return
  shutdownRequested = true
  console.log(`[dev] 收到 ${signal}，正在安全停止 Web 与后台任务。`)
  await supervisor.stop()
  process.exitCode = signal === 'SIGINT' ? 130 : 143
}

process.once('SIGINT', () => { void shutdown('SIGINT') })
process.once('SIGTERM', () => { void shutdown('SIGTERM') })

try {
  await supervisor.start()
  console.log('[dev] 统一入口已启动：Web/API + Shadow Worker + 自动健康检查 + 收盘报告 + 单股研究采集 + 价格趋势日更。')
  console.log(opportunityEnabled
    ? '[dev] 机会雷达 Worker 已纳入托管；SEC 轮询异常只重试，不影响 Web。'
    : '[dev] 机会雷达未启动：ENABLE_OPPORTUNITY_RADAR 不为 true，雷达面板与 /api 也一并关闭。')
  console.log('[dev] Shadow 属于非关键旁路；异常不会中断 Web，也不会自动切换正式引擎。')
} catch (error) {
  await supervisor.stop()
  console.error(`[dev] Web 主服务启动失败：${error instanceof Error ? error.message : 'UNKNOWN_ERROR'}`)
  process.exitCode = 1
}
