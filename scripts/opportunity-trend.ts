import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteTrendRepository } from '../server/db/trend-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { createTrendRunner, runTrendCli } from '../server/trend/runner.ts'
import { createSqliteTrendRunStore } from '../server/trend/store.ts'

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

export async function runOpportunityTrend(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  loadEnvFile()
  const enabled = process.env.ENABLE_OPPORTUNITY_TREND === 'true'
  const databaseArgument = argv.find((argument) => argument.startsWith('--db='))
  if (argv.filter((argument) => argument.startsWith('--db=')).length > 1
    || databaseArgument === '--db='
    || argv.some((argument) => !argument.startsWith('--db=') && !argument.startsWith('--date='))) {
    console.error('[opportunity-trend] INVALID_ARGUMENTS')
    return 2
  }
  const dateArguments = argv.filter((argument) => argument.startsWith('--date='))
  if (!enabled) {
    return runTrendCli({
      args: dateArguments, enabled, write: (message) => console.log(message),
      runner: { run: async () => { throw new Error('feature disabled') } },
    })
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    const databasePath = databaseArgument?.slice('--db='.length)
      || process.env.OPPORTUNITY_DB_PATH?.trim()
      || undefined
    database = openSignalDatabase(databasePath)
    const repository = new SqliteTrendRepository(database)
    const provider = new AlpacaProvider({
      keyId: requiredEnvironment('ALPACA_API_KEY_ID'),
      secretKey: requiredEnvironment('ALPACA_API_SECRET_KEY'),
    })
    const runner = createTrendRunner({
      store: createSqliteTrendRunStore(repository),
      getBars: (symbols, timeframe, start, end) => provider.getBars(symbols, timeframe, start, end),
    })
    return await runTrendCli({
      args: dateArguments, runner, enabled, write: (message) => console.log(message),
    })
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('缺少环境变量 ')
      ? error.message : '趋势机会命令启动失败'
    console.error(`[opportunity-trend] ${message}`)
    return 1
  } finally {
    database?.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOpportunityTrend()
}
