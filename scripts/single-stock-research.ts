import type { DatabaseSync } from 'node:sqlite'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteSingleStockResearchRepository } from '../server/db/single-stock-research-repository.ts'
import { SqliteWatchlistRepository } from '../server/db/watchlist-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { createSingleStockResearchRunner, createSqliteSingleStockResearchRunStore, runSingleStockResearchCli } from '../server/single-stock/research-runner.ts'

function loadEnvFile(): void {
  try {
    process.loadEnvFile?.('.env')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

function isResearchEnabled(): boolean {
  return process.env.ENABLE_SINGLE_STOCK_RESEARCH !== 'false'
}

let db: DatabaseSync | undefined

try {
  loadEnvFile()
  const enabled = isResearchEnabled()
  if (!enabled) {
    process.exitCode = await runSingleStockResearchCli({
      args: process.argv.slice(2), enabled, write: (message) => console.log(message),
      runner: { run: async () => { throw new Error('feature disabled') } },
    })
  } else {
    const provider = new AlpacaProvider({
      keyId: requiredEnvironment('ALPACA_API_KEY_ID'),
      secretKey: requiredEnvironment('ALPACA_API_SECRET_KEY'),
    })
    db = openSignalDatabase()
    const repository = new SqliteSingleStockResearchRepository(db)
    const watchlists = new SqliteWatchlistRepository(db)
    const runner = createSingleStockResearchRunner({
      store: createSqliteSingleStockResearchRunStore({ repository, watchlists }),
      getBars: (symbols, timeframe, start, end) => provider.getBars(symbols, timeframe, start, end),
    })
    process.exitCode = await runSingleStockResearchCli({
      args: process.argv.slice(2), runner, enabled, write: (message) => console.log(message),
    })
  }
} catch (error) {
  const message = error instanceof Error && error.message.startsWith('缺少环境变量 ')
    ? error.message
    : '单股研究命令启动失败'
  console.error(`[single-stock-research] ${message}`)
  process.exitCode = 1
} finally {
  db?.close()
}
