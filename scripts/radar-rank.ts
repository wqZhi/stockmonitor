import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { RadarArgumentError, resolveRadarDatabasePath } from '../server/radar/database-path.ts'
import {
  latestRankingSnapshot, openCandidateOutcomes, openMissingCandidateOutcomes, recordRankingRun,
  upsertSymbolNames,
} from '../server/db/radar-ranking-repository.ts'
import { fetchJson } from '../server/providers/http.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { countDetectorSessions, recordDetectorRun } from '../server/db/radar-detector-repository.ts'
import { createOutcomeRunner } from '../server/radar/outcome-runner.ts'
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
    const completedAt = new Date().toISOString()
    // 名称查找表每次都刷，且覆盖整个合格宇宙而不只是今天通过门禁的那些：
    // 名字属于符号，与它今天有没有过门禁无关。
    const names = upsertSymbolNames(database, result.companyNames, completedAt)
    if (names > 0) console.log(`[radar-rank] 刷新 ${names} 个标的名称`)

    const written = recordRankingRun(database, { ...result, completedAt })
    if (written) {
      // 对全部可评分标的开 PENDING，不只是展示的前 25：排序的价值只能拿它排的那个池子来量
      const opened = openCandidateOutcomes(database, result.sessionDate,
        result.candidates.map((candidate, index) => ({ symbol: candidate.symbol, rank: index + 1 })),
        completedAt)
      console.log(`[radar-rank] 已记录 ${result.candidates.length} 条候选 · 新开 ${opened} 条待结算`)
    } else {
      console.log(`[radar-rank] ALREADY_RECORDED ${result.sessionDate}；同一交易日不写第二份名单`)
    }

    // move-v1：同一次取数、同一个流动性池、同一个交易日。两条线的成绩单因此天然可比。
    const moveWritten = recordDetectorRun(database, {
      ...result.move,
      completedAt,
      candidates: result.move.candidates,
    })
    const moveExcluded = Object.entries(result.move.exclusionCounts)
      .sort(([, left], [, right]) => right - left)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(' · ')
    console.log(`[radar-rank] move-v1 ${result.move.sessionDate} ·`
      + ` ${result.move.candidates.length} 只可评分 · 剔除：${moveExcluded || '无'}`
      + ` · ${moveWritten ? `已记录（累计 ${countDetectorSessions(database, result.move.ruleVersion)} 个交易日）` : '同一交易日已记录，不写第二份'}`)

    // 自检补齐：有名单但没开待结算的场次（早于结算功能存在、或上次跑崩在中间）。
    // 每个已记录场次都是一份真实前向样本，事后无法再造。
    const healed = openMissingCandidateOutcomes(database, completedAt)
    if (healed > 0) console.log(`[radar-rank] 补齐历史场次的待结算 ${healed} 条`)

    // 顺手结算到期的前向结果，共用同一次 provider 通道
    const outcomes = await createOutcomeRunner({
      database,
      getBars: (symbols, timeframe, start, end) => provider.getBars(symbols, timeframe, start, end),
    }).run()
    console.log(`[radar-rank] 前向结算：待结算 ${outcomes.pending}`
      + ` · 已结算 ${outcomes.resolved} · 不可结算 ${outcomes.unresolvable}`
      + ` · 仍在等 ${outcomes.stillPending} · 完成批次 ${outcomes.cohortsSettled}`)
    if (outcomes.providerFailures.length > 0) {
      console.log(`[radar-rank] 结算取数失败 ${outcomes.providerFailures.length} 批：${outcomes.providerFailures[0]}`)
    }

    if (written) printTable(latestRankingSnapshot(database)?.candidates ?? [])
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
