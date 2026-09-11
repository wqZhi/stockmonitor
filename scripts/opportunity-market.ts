import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteOpportunityRepository } from '../server/db/opportunity-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { runOpportunityMarketCycle } from '../server/opportunity/market-worker.ts'

export interface OpportunityMarketCliOptions {
  readonly databasePath?: string
  readonly now?: string
  readonly limit?: number
}

function loadEnvFile(): void {
  try {
    process.loadEnvFile?.('.env')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function runOpportunityMarket(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let options: OpportunityMarketCliOptions
  try {
    loadEnvFile()
    options = parseArgs(argv)
  } catch (error) {
    console.error(`[opportunity:market] ${error instanceof Error ? error.message : 'invalid arguments'}`)
    console.error('用法：npm run opportunity:market -- [--db=path] [--limit=100] [--now=ISO-8601]')
    return 2
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    database = openSignalDatabase(options.databasePath)
    const keyId = process.env.ALPACA_API_KEY_ID ?? process.env.ALPACA_KEY_ID
    const secretKey = process.env.ALPACA_API_SECRET_KEY ?? process.env.ALPACA_SECRET_KEY
    const provider = new AlpacaProvider({ keyId, secretKey })
    const summary = await runOpportunityMarketCycle({
      repository: new SqliteOpportunityRepository(database),
      provider,
      limit: options.limit,
      ...(options.now ? { now: () => new Date(options.now as string) } : {}),
    })
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      databasePath: options.databasePath ?? 'data/signals.sqlite',
      mode: 'SHADOW',
      summary,
    }, null, 2))
    return summary.status === 'DEGRADED' ? 1 : 0
  } catch (error) {
    console.error(`[opportunity:market] ${error instanceof Error ? error.message : 'market cycle failed'}`)
    return 1
  } finally {
    database?.close()
  }
}

function parseArgs(argv: readonly string[]): OpportunityMarketCliOptions {
  let databasePath: string | undefined
  let now: string | undefined
  let limit: number | undefined
  for (const argument of argv) {
    const [key, ...rest] = argument.split('=')
    const value = rest.join('=').trim()
    if (!value && key !== '--help') throw new Error(`${key} 需要值`)
    switch (key) {
      case '--db': databasePath = value; break
      case '--now':
        if (!Number.isFinite(Date.parse(value))) throw new Error('--now 必须是有效 ISO-8601 时间')
        now = value
        break
      case '--limit':
        limit = Number(value)
        if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) throw new Error('--limit 必须是 1–1000 的整数')
        break
      case '--help': throw new Error('请使用 --db、--limit、--now')
      default: throw new Error(`未知参数：${key}`)
    }
  }
  return Object.freeze({
    ...(databasePath ? { databasePath } : {}),
    ...(now ? { now } : {}),
    ...(limit === undefined ? {} : { limit }),
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOpportunityMarket()
}
