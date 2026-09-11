import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import { readRuleConfigFresh } from '../server/config/rules.ts'
import { openSignalDatabase } from '../server/db/database.ts'
import { createProviderShadowCollector } from '../server/market/shadow-collector.ts'
import { createShadowWorker, type ShadowWorker } from '../server/market/shadow-worker.ts'

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

let db: DatabaseSync | undefined
let worker: ShadowWorker | undefined
let shuttingDown = false
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[shadow-worker] 收到 ${signal}，等待当前周期结束`)
  await worker?.stop()
  db?.close()
  db = undefined
  console.log('[shadow-worker] 已安全停止并释放租约')
}

try {
  try {
    process.loadEnvFile?.('.env')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const alpacaKeyId = requiredEnvironment('ALPACA_API_KEY_ID')
  const alpacaSecretKey = requiredEnvironment('ALPACA_API_SECRET_KEY')
  db = openSignalDatabase()
  const collector = createProviderShadowCollector({
    alpacaKeyId,
    alpacaSecretKey,
    massiveApiKey: process.env.MASSIVE_API_KEY?.trim(),
  }, db)
  worker = createShadowWorker({
    db,
    ownerId: `shadow-worker-${process.pid}-${randomUUID()}`,
    loadRules: readRuleConfigFresh,
    collect: collector,
    onFatal: (code) => {
      console.error(`[shadow-worker] 致命错误：${code}，进程将停止`)
      process.exitCode = 1
    },
  })
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))

  const started = await worker.start()
  if (!started) {
    db.close()
    db = undefined
    console.error('[shadow-worker] 另一个实例持有有效租约，本实例未启动')
    process.exitCode = 1
  } else {
    console.log(`[shadow-worker] 已启动 pid=${process.pid}；按纽约交易时段每分钟采样`)
  }
} catch (error) {
  await worker?.stop()
  db?.close()
  db = undefined
  console.error(`[shadow-worker] 启动失败：${error instanceof Error ? error.message : 'UNKNOWN_ERROR'}`)
  process.exitCode = 1
}
