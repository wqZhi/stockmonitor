import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'

/**
 * Phase 0 scoreboard: per rule version and horizon, how the core engine's signals
 * compare with having simply held SPY over the identical window.
 *
 * This command deliberately reports no win rate, no significance and no verdict. It
 * exists to make the engine falsifiable, not to declare it validated — the current
 * ledger holds a few weeks of observations, far below anything a directional claim
 * could rest on. Read the sample column before reading anything else.
 */
export const MINIMUM_SAMPLE_FOR_REVIEW = 100

interface ReportRow {
  ruleVersion: string
  horizon: string
  direction: string
  samples: number
  avgReturn: number
  avgSpyReturn: number
  avgExcess: number
  positiveExcess: number
}

export function collectRows(db: ReturnType<typeof openSignalDatabase>): ReportRow[] {
  return db.prepare(`
    SELECT s.rule_version AS ruleVersion, o.horizon AS horizon, s.direction AS direction,
      count(*) AS samples,
      round(avg(o.return_pct), 3) AS avgReturn,
      round(avg(o.spy_return_pct), 3) AS avgSpyReturn,
      round(avg(o.excess_return_pct), 3) AS avgExcess,
      sum(CASE WHEN o.excess_return_pct > 0 THEN 1 ELSE 0 END) AS positiveExcess
    FROM signal_outcomes o
    JOIN signals s ON s.id = o.signal_id
    WHERE o.excess_return_pct IS NOT NULL
    GROUP BY s.rule_version, o.horizon, s.direction
    ORDER BY s.rule_version, o.horizon, s.direction
  `).all() as unknown as ReportRow[]
}

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width)
}

export interface ReportCoverage {
  readonly benchmarked: number
  readonly resolved: number
  /** Distinct signals behind the benchmarked rows — the only honest sample count. */
  readonly signals: number
}

export function formatReport(rows: readonly ReportRow[], coverage: ReportCoverage): string {
  const lines: string[] = []
  lines.push('信号 vs 被动持有 SPY（同一执行窗口）')
  lines.push('='.repeat(78))
  lines.push(`已解析结果 ${coverage.resolved} 条，其中 ${coverage.benchmarked} 条带基准`)
  lines.push(`独立信号 ${coverage.signals} 个（每个信号产生 1d/3d/5d 三条结果）`)
  lines.push('')

  if (rows.length === 0) {
    lines.push('没有带基准的结果。先运行 npm run backfill:benchmark')
    return lines.join('\n')
  }

  lines.push([pad('规则版本', 26), pad('周期', 6), pad('方向', 9), pad('样本', 6),
    pad('信号%', 9), pad('SPY%', 9), pad('超额%', 9), '超额为正'].join(''))
  lines.push('-'.repeat(78))
  for (const row of rows) {
    lines.push([
      pad(row.ruleVersion, 26), pad(row.horizon, 6), pad(row.direction, 9), pad(row.samples, 6),
      pad(row.avgReturn, 9), pad(row.avgSpyReturn, 9), pad(row.avgExcess, 9),
      `${row.positiveExcess}/${row.samples}`,
    ].join(''))
  }

  const total = rows.reduce((sum, row) => sum + row.samples, 0)
  lines.push('')
  lines.push(`总结果行 ${total} · 独立信号 ${coverage.signals}`)
  lines.push('')
  lines.push('⚠ 样本量说明')
  if (coverage.signals < MINIMUM_SAMPLE_FOR_REVIEW) {
    lines.push(`  独立信号仅 ${coverage.signals} 个，低于人工复核门槛 ${MINIMUM_SAMPLE_FOR_REVIEW} 个。`)
    lines.push('  样本量以独立信号计，不以结果行计：1d/3d/5d 出自同一决策，不是三次独立观测。')
  }
  lines.push('  本报告只说明"测量已接通"，不构成胜率、统计显著性或交易依据。')
  lines.push('  全部样本落在单一市场环境的数周内，无法区分规则效果与当期行情。')
  lines.push('  阈值仍属待验证规则版本；超额为负不代表规则必然失效，样本不足同样无法证明其有效。')
  return lines.join('\n')
}

export function runReport(argv: readonly string[] = process.argv.slice(2)): number {
  let databasePath: string | undefined
  for (const arg of argv) {
    if (arg.startsWith('--db=')) databasePath = arg.slice('--db='.length)
    else {
      console.error(`[report:benchmark] unknown argument: ${arg}`)
      console.error('用法：npm run report:benchmark -- [--db=path]')
      return 2
    }
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    database = openSignalDatabase(databasePath)
    const coverage = database.prepare(`
      SELECT count(return_pct) AS resolved, count(excess_return_pct) AS benchmarked,
        count(DISTINCT CASE WHEN excess_return_pct IS NOT NULL THEN signal_id END) AS signals
      FROM signal_outcomes
    `).get() as unknown as ReportCoverage
    console.log(formatReport(collectRows(database), coverage))
    return 0
  } catch (error) {
    console.error(`[report:benchmark] ${error instanceof Error ? error.message : String(error)}`)
    return 1
  } finally {
    database?.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = runReport()
}
