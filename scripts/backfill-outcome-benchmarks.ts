import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { backfillOutcomeBenchmarks } from '../server/db/signal-log.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'

/**
 * One-off Phase 0 backfill: adds the passive SPY benchmark to core-engine outcomes
 * that were resolved before the v20 migration existed.
 *
 * Writes only the four benchmark columns. Returns and execution prices are never
 * rewritten, so a rerun cannot change history — rows already benchmarked are not
 * re-examined, and rows without SPY coverage stay NULL and are reported as skipped.
 */
export interface BackfillCliOptions {
  readonly databasePath?: string
  readonly dryRun: boolean
}

function loadEnvFile(): void {
  try {
    process.loadEnvFile?.('.env')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export function parseArgs(argv: readonly string[]): BackfillCliOptions {
  let databasePath: string | undefined
  let dryRun = false
  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true
    else if (arg.startsWith('--db=')) databasePath = arg.slice('--db='.length)
    else throw new Error(`unknown argument: ${arg}`)
  }
  return { databasePath, dryRun }
}

export async function runBackfill(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let options: BackfillCliOptions
  try {
    loadEnvFile()
    options = parseArgs(argv)
  } catch (error) {
    console.error(`[backfill:benchmark] ${error instanceof Error ? error.message : 'invalid arguments'}`)
    console.error('用法：npm run backfill:benchmark -- [--db=path] [--dry-run]')
    return 2
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    database = openSignalDatabase(options.databasePath)

    const scope = database.prepare(`
      SELECT count(*) AS pending, min(executed_at) AS first, max(executed_at) AS last
      FROM signal_outcomes
      WHERE resolved_at IS NOT NULL AND return_pct IS NOT NULL AND executed_at IS NOT NULL
        AND spy_return_pct IS NULL AND method_version = 'first-open-hilo-v2'
    `).get() as unknown as { pending: number; first: string | null; last: string | null }

    if (scope.pending === 0 || scope.first === null || scope.last === null) {
      console.log('[backfill:benchmark] 没有待回填的结果')
      return 0
    }
    console.log(`[backfill:benchmark] 待回填 ${scope.pending} 行，执行日 ${scope.first} → ${scope.last}`)

    // Pad the window: the longest horizon is 5 trading days past the last execution.
    // The tail stays 16 minutes behind now, matching dashboard-service — Alpaca's free
    // Basic entitlement rejects SIP queries that reach into the last 15 minutes.
    const start = new Date(new Date(scope.first).getTime() - 5 * 24 * 60 * 60 * 1_000)
    const end = new Date(new Date(scope.last).getTime() + 21 * 24 * 60 * 60 * 1_000)
    const delayedNow = new Date(Date.now() - 16 * 60_000)
    const cappedEnd = end.getTime() > delayedNow.getTime() ? delayedNow : end

    const provider = new AlpacaProvider({
      keyId: process.env.ALPACA_API_KEY_ID ?? process.env.ALPACA_KEY_ID,
      secretKey: process.env.ALPACA_API_SECRET_KEY ?? process.env.ALPACA_SECRET_KEY,
    })
    const bars = await provider.getBars(['SPY'], '1Day', start, cappedEnd)
    if (!bars.status.ok || bars.data?.SPY === undefined) {
      console.error(`[backfill:benchmark] SPY 日线不可用：${bars.status.message ?? '未知错误'}`)
      return 1
    }
    console.log(`[backfill:benchmark] 取得 SPY 日线 ${bars.data.SPY.length} 条`)

    if (options.dryRun) {
      console.log('[backfill:benchmark] --dry-run：不写入')
      return 0
    }

    const summary = backfillOutcomeBenchmarks(database, { SPY: bars.data.SPY }, cappedEnd)
    console.log(`[backfill:benchmark] 检视 ${summary.examined} · 已填充 ${summary.filled} · 跳过 ${summary.skipped}`)
    if (summary.skipped > 0) {
      console.log('[backfill:benchmark] 跳过的行缺少覆盖其窗口的 SPY 日线，基准保持为空（不猜）')
    }
    return 0
  } catch (error) {
    console.error(`[backfill:benchmark] ${error instanceof Error ? error.message : String(error)}`)
    return 1
  } finally {
    database?.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runBackfill().then((code) => { process.exitCode = code })
}
