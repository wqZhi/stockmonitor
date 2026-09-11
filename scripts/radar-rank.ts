import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { RadarArgumentError, resolveRadarDatabasePath } from '../server/radar/database-path.ts'
import { latestRankingSnapshot, recordRankingRun } from '../server/db/radar-ranking-repository.ts'
import { fetchJson } from '../server/providers/http.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import {
  createRankingRunner, RankingRunError, type RankingUniverseAsset,
} from '../server/radar/ranking-runner.ts'

/** Alpaca's asset list lives on the trading host, not the market-data host. */
const ASSETS_URL = 'https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity'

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

function parseAssets(payload: unknown): readonly RankingUniverseAsset[] {
  if (!Array.isArray(payload)) return []
  return payload.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const asset = entry as Record<string, unknown>
    if (typeof asset.symbol !== 'string' || typeof asset.exchange !== 'string') return []
    return [{
      symbol: asset.symbol,
      name: typeof asset.name === 'string' ? asset.name : '',
      exchange: asset.exchange,
      tradable: asset.tradable === true,
    }]
  })
}

export async function runRadarRank(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  loadEnvFile()
  if (process.env.ENABLE_OPPORTUNITY_RADAR !== 'true') {
    console.log('[radar-rank] SKIPPED 机会雷达未启用')
    return 0
  }
  const dryRun = argv.includes('--dry-run')
  let databasePath: string | undefined
  try { databasePath = resolveRadarDatabasePath(argv, ['--dry-run']) }
  catch (error) {
    console.error(`[radar-rank] INVALID_ARGUMENTS ${error instanceof RadarArgumentError ? error.message : ''}`)
    return 2
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    const keyId = requiredEnvironment('ALPACA_API_KEY_ID')
    const secretKey = requiredEnvironment('ALPACA_API_SECRET_KEY')
    const provider = new AlpacaProvider({ keyId, secretKey })
    const runner = createRankingRunner({
      listAssets: async () => parseAssets(await fetchJson(ASSETS_URL, {
        headers: { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secretKey },
      }, 90_000)),
      getBars: (symbols, timeframe, start, end) => provider.getBars(symbols, timeframe, start, end),
    })

    const result = await runner.run()
    const excluded = Object.entries(result.exclusionCounts)
      .sort(([, left], [, right]) => right - left)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(' · ')
    console.log(`[radar-rank] ${result.sessionDate} · ${result.universeSize} 普通股`
      + ` → ${result.liquidSize} 流动性合格 → ${result.candidates.length} 可评分`)
    console.log(`[radar-rank] 剔除：${excluded || '无'}`)

    if (dryRun) {
      console.log('[radar-rank] DRY-RUN 未写库')
      printTable(result.candidates.slice(0, 25))
      return 0
    }

    database = openSignalDatabase(databasePath)
    const written = recordRankingRun(database, { ...result, completedAt: new Date().toISOString() })
    if (!written) {
      console.log(`[radar-rank] ALREADY_RECORDED ${result.sessionDate}；同一交易日不写第二份名单`)
      return 0
    }
    console.log(`[radar-rank] 已记录 ${result.candidates.length} 条候选`)
    printTable(latestRankingSnapshot(database)?.candidates ?? [])
    return 0
  } catch (error) {
    if (error instanceof RankingRunError) {
      console.error(`[radar-rank] ${error.code} ${error.message}`)
      return 3
    }
    const message = error instanceof Error && error.message.startsWith('缺少环境变量 ')
      ? error.message : '排名运行启动失败'
    console.error(`[radar-rank] ${message}`)
    return 1
  } finally {
    database?.close()
  }
}

function printTable(rows: readonly {
  readonly symbol: string; readonly momentum12_1: number; readonly return63: number
  readonly distanceToSma: number; readonly returnExTopDays: number; readonly advUsd: number
  readonly previousRank?: number | null; readonly sessionsOnList?: number
}[]): void {
  if (rows.length === 0) return
  console.log('\n  #  代码    12-1动量  63日涨幅  距50DMA  去跳变    成交额   入榜  名次变化')
  console.log('  ' + '-'.repeat(74))
  rows.forEach((row, index) => {
    const move = row.previousRank === undefined ? ''
      : row.previousRank === null ? '新入榜'
        : `#${row.previousRank} → #${index + 1}`
    console.log('  ' + [
      String(index + 1).padStart(2), row.symbol.padEnd(6),
      `${(row.momentum12_1 * 100).toFixed(0)}%`.padStart(8),
      `${row.return63 >= 0 ? '+' : ''}${(row.return63 * 100).toFixed(0)}%`.padStart(8),
      `+${(row.distanceToSma * 100).toFixed(0)}%`.padStart(7),
      `${(row.returnExTopDays * 100).toFixed(0)}%`.padStart(7),
      `$${(row.advUsd / 1e6).toFixed(0)}M`.padStart(8),
      String(row.sessionsOnList ?? '').padStart(4),
      move.padStart(10),
    ].join('  '))
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await runRadarRank()
}
