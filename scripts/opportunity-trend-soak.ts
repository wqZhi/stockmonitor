import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteTrendRepository } from '../server/db/trend-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { replayTrendHistory } from '../server/trend/replay.ts'
import { TREND_UNIVERSE_V1 } from '../server/trend/rules.ts'
import { parseTrendSoakArgs } from '../server/trend/soak-cli.ts'
import { createSqliteTrendRunStore } from '../server/trend/store.ts'

const DAY_MILLISECONDS = 86_400_000
const HISTORY_DAYS = 430

function loadEnvFile(): void {
  try { process.loadEnvFile?.('.env') } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

export async function runOpportunityTrendSoak(args: readonly string[] = process.argv.slice(2)): Promise<number> {
  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    loadEnvFile()
    const options = parseTrendSoakArgs(args)
    const provider = new AlpacaProvider({
      keyId: requiredEnvironment('ALPACA_API_KEY_ID'),
      secretKey: requiredEnvironment('ALPACA_API_SECRET_KEY'),
    })
    const start = new Date(Date.parse(`${options.from}T00:00:00.000Z`) - (HISTORY_DAYS * DAY_MILLISECONDS))
    const end = new Date(Date.parse(`${options.to}T23:59:59.999Z`))
    const symbols = Object.freeze([...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks])
    const market = await provider.getBars(symbols, '1Day', start, end)
    if (!market.status.ok || !market.data) {
      console.error('[opportunity-trend-soak] PROVIDER_UNAVAILABLE')
      return 1
    }
    database = openSignalDatabase(options.databasePath)
    const result = replayTrendHistory({
      store: createSqliteTrendRunStore(new SqliteTrendRepository(database)),
      bars: market.data,
      from: options.from,
      to: options.to,
    })
    console.log(JSON.stringify({ mode: 'SHADOW_REPLAY', universe: TREND_UNIVERSE_V1.version, ...result }, null, 2))
    return result.status === 'COMPLETED' ? 0 : 1
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('缺少环境变量 ')
      ? error.message : '历史回放启动失败，请检查隔离数据库与日期参数'
    console.error(`[opportunity-trend-soak] ${message}`)
    return 2
  } finally {
    database?.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOpportunityTrendSoak()
}
