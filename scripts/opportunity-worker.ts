import { randomUUID } from 'node:crypto'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteOpportunityRepository } from '../server/db/opportunity-repository.ts'
import { SecSourceAdapter } from '../server/opportunity/sec-source.ts'
import {
  createSecTickerMapLoader,
  loadSecTickerResolver,
  parseTickerOverrides,
} from '../server/opportunity/sec-ticker-map.ts'
import { createOpportunityWorker } from '../server/opportunity/worker.ts'

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

let database: ReturnType<typeof openSignalDatabase> | undefined
let worker: ReturnType<typeof createOpportunityWorker> | undefined
let stopping = false

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return
  stopping = true
  console.log(`[opportunity-worker] 收到 ${signal}，等待当前 SEC 周期结束`)
  await worker?.stop()
  database?.close()
  database = undefined
  console.log('[opportunity-worker] 已安全停止；历史机会账本保持只读')
}

try {
  try {
    process.loadEnvFile?.('.env')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const feedUrl = requiredEnvironment('SEC_FEED_URL')
  const userAgent = requiredEnvironment('SEC_USER_AGENT')
  const overrides = parseTickerOverrides(process.env.SEC_TICKER_MAP_JSON)
  const tickerMapLoader = createSecTickerMapLoader({ userAgent })
  const tickerMap = await loadSecTickerResolver(tickerMapLoader, overrides)
  const tickerResolver = tickerMap.resolver
  const pollIntervalMs = process.env.SEC_POLL_INTERVAL_MS ? Number(process.env.SEC_POLL_INTERVAL_MS) : 60_000
  database = openSignalDatabase(process.env.OPPORTUNITY_DB_PATH?.trim() || undefined)
  const repository = new SqliteOpportunityRepository(database)
  const adapter = new SecSourceAdapter({ userAgent })
  worker = createOpportunityWorker({
    repository,
    adapter,
    feedUrl,
    tickerForCik: tickerResolver.tickerForCik,
    pollIntervalMs,
    onError: (error) => console.error(`[opportunity-worker] 周期失败：${error instanceof Error ? error.message : 'UNKNOWN_ERROR'}`),
  })
  process.once('SIGINT', () => { void shutdown('SIGINT') })
  process.once('SIGTERM', () => { void shutdown('SIGTERM') })
  const started = await worker.start()
  if (!started) throw new Error('Opportunity Worker 已经在运行')
  console.log(`[opportunity-worker] 已启动 pid=${process.pid}；Shadow 模式；poll=${pollIntervalMs}ms；不发送通知`)
  console.log(`[opportunity-worker] owner=${randomUUID()}；仅 SEC 8-K/6-K 临床 topline`)
  if (tickerMap.degraded) {
    console.error(`[opportunity-worker] CIK 映射暂不可用（${tickerMap.errorCode ?? 'SEC_TICKER_MAP_REQUEST_FAILED'}）；继续运行，未映射候选将 fail-closed`)
  }
  console.log(`[opportunity-worker] CIK 映射：${tickerMap.degraded ? 'degraded；' : ''}resolved=${tickerResolver.size}；override=${tickerResolver.overrideCount}；ambiguous=${tickerResolver.ambiguousCount}`)
} catch (error) {
  await worker?.stop()
  database?.close()
  database = undefined
  console.error(`[opportunity-worker] 启动失败：${error instanceof Error ? error.message : 'UNKNOWN_ERROR'}`)
  process.exitCode = 1
}
