import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { RadarArgumentError, resolveRadarDatabasePath } from '../server/radar/database-path.ts'
import {
  appendCommitmentEvent, listCommitments, recordCommitmentCheck,
} from '../server/db/radar-commitment-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { createExitChecker, type ExitCheckStore } from '../server/radar/exit-checker.ts'

/**
 * Daily evaluation of pre-committed exit rules.
 *
 * Deliberately takes no `--date`: unlike the session-keyed trend run, this check always
 * reads through to the newest available bar and cannot be re-run for an arbitrary past
 * date. Accepting a date would imply a replay the ledger does not support.
 */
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

export async function runRadarExitCheck(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  loadEnvFile()
  if (process.env.ENABLE_OPPORTUNITY_RADAR !== 'true') {
    console.log('[radar-exit-check] SKIPPED 机会雷达未启用')
    return 0
  }
  let databasePath: string | undefined
  try { databasePath = resolveRadarDatabasePath(argv) }
  catch (error) {
    console.error(`[radar-exit-check] INVALID_ARGUMENTS ${error instanceof RadarArgumentError ? error.message : ''}`)
    return 2
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    database = openSignalDatabase(databasePath)
    const db = database
    const provider = new AlpacaProvider({
      keyId: requiredEnvironment('ALPACA_API_KEY_ID'),
      secretKey: requiredEnvironment('ALPACA_API_SECRET_KEY'),
    })
    const store: ExitCheckStore = {
      listOpen: (asOf) => listCommitments(db, { status: 'OPEN', asOf }),
      recordCheck: (input) => recordCommitmentCheck(db, input),
      appendTriggered: (input) => appendCommitmentEvent(db, {
        commitmentId: input.commitmentId,
        kind: 'EXIT_RULE_TRIGGERED',
        occurredAt: input.occurredAt,
        sessionDate: input.sessionDate,
        price: input.price,
        note: input.reason,
      }),
    }
    const summary = await createExitChecker({
      store,
      getBars: (symbols, timeframe, start, end) => provider.getBars(symbols, timeframe, start, end),
    }).run()

    console.log(`[radar-exit-check] ${summary.sessionDate} 检查 ${summary.checked} 条`
      + ` · 触发 ${summary.triggered} · 未触发 ${summary.notTriggered} · 数据不足 ${summary.insufficient}`)
    if (summary.newlyTriggered.length > 0) {
      console.log(`[radar-exit-check] 新触发：${summary.newlyTriggered.join(', ')}`)
    }
    // 数据不足不是成功。退出码 3 表示"证据未就位、应由后续维护轮次重试"，
    // 与 dev supervisor 既有约定一致，不会把 Web 拖下来。
    return summary.insufficient > 0 ? 3 : 0
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('缺少环境变量 ')
      ? error.message : '出场检查启动失败'
    console.error(`[radar-exit-check] ${message}`)
    return 1
  } finally {
    database?.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await runRadarExitCheck()
}
