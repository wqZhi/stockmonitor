import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteTrendRepository } from '../server/db/trend-repository.ts'
import { SqliteTrendValidationRepository } from '../server/db/trend-validation-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import type { BarsBySymbol } from '../server/providers/types.ts'
import { replayTrendHistory } from '../server/trend/replay.ts'
import { TREND_UNIVERSE_V1 } from '../server/trend/rules.ts'
import { parseTrendSoakArgs } from '../server/trend/soak-cli.ts'
import { createSqliteTrendRunStore } from '../server/trend/store.ts'
import { runTrendValidation } from '../server/trend/validation-runner.ts'

const DAY_MILLISECONDS = 86_400_000
const HISTORY_DAYS = 430

interface ReportProvider {
  getBars(
    symbols: readonly string[],
    timeframe: '1Day',
    start: Date,
    end: Date,
  ): Promise<Readonly<{ status: Readonly<{ ok: boolean }>; data?: BarsBySymbol }>>
}

export interface OpportunityTrendReportDependencies {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly createProvider: (credentials: Readonly<{ keyId: string; secretKey: string }>) => ReportProvider
  readonly openDatabase: typeof openSignalDatabase
  readonly now: () => Date
  readonly write: (value: string) => void
  readonly writeError: (value: string) => void
}

function defaultDependencies(): OpportunityTrendReportDependencies {
  try { process.loadEnvFile?.('.env') } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const dependencies: OpportunityTrendReportDependencies = {
    environment: process.env,
    createProvider: ({ keyId, secretKey }) => new AlpacaProvider({ keyId, secretKey }),
    openDatabase: openSignalDatabase,
    now: () => new Date(),
    write: (value) => console.log(value),
    writeError: (value) => console.error(value),
  }
  return Object.freeze(dependencies)
}

export async function runOpportunityTrendReport(
  args: readonly string[] = process.argv.slice(2),
  dependencies: OpportunityTrendReportDependencies = defaultDependencies(),
): Promise<number> {
  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    const options = parseTrendSoakArgs(args)
    const keyId = requiredEnvironment(dependencies.environment, 'ALPACA_API_KEY_ID')
    const secretKey = requiredEnvironment(dependencies.environment, 'ALPACA_API_SECRET_KEY')
    const provider = dependencies.createProvider({ keyId, secretKey })
    const start = new Date(Date.parse(`${options.from}T00:00:00.000Z`) - HISTORY_DAYS * DAY_MILLISECONDS)
    const end = new Date(`${options.to}T23:59:59.999Z`)
    const symbols = Object.freeze([...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks])
    const market = await provider.getBars(symbols, '1Day', start, end)
    if (!market.status.ok || !market.data) {
      dependencies.writeError('[opportunity-trend-report] PROVIDER_UNAVAILABLE')
      return 1
    }

    database = dependencies.openDatabase(options.databasePath)
    const trendRepository = new SqliteTrendRepository(database)
    const trendReplay = replayTrendHistory({
      store: createSqliteTrendRunStore(trendRepository),
      bars: market.data,
      from: options.from,
      to: options.to,
    })
    if (trendReplay.status !== 'COMPLETED') {
      dependencies.writeError('[opportunity-trend-report] TREND_REPLAY_DEGRADED')
      return 1
    }
    const validation = runTrendValidation({
      trendRepository,
      validationRepository: new SqliteTrendValidationRepository(database),
      bars: market.data,
      from: options.from,
      to: options.to,
      generatedAt: dependencies.now().toISOString(),
    })
    dependencies.write(JSON.stringify({
      mode: 'SHADOW',
      scope: 'PRICE_ONLY',
      validation: 'UNVALIDATED',
      databasePath: options.databasePath,
      universe: TREND_UNIVERSE_V1.version,
      trendReplay,
      validationRun: {
        id: validation.runId,
        state: validation.runState,
        baselineEpisodes: validation.baselineEpisodes,
        baselineOutcomesResolved: validation.baselineOutcomesResolved,
      },
      report: validation.report,
    }, null, 2))
    return 0
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('缺少环境变量 ')
      ? error.message
      : '长期验证报告启动失败，请检查隔离数据库、日期参数与历史行情'
    dependencies.writeError(`[opportunity-trend-report] ${message}`)
    return 2
  } finally {
    database?.close()
  }
}

function requiredEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = environment[name]?.trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOpportunityTrendReport()
}
