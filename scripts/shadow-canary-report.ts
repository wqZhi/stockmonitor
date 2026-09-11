import { openSignalDatabase } from '../server/db/database.ts'
import {
  getShadowCanaryPriorStates,
  getShadowReportRuleVersion,
  listShadowCanaryRows,
} from '../server/db/shadow-report.ts'
import { analyzeShadowCanary } from '../server/market/shadowCanary.ts'

const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function requestedDate(args: readonly string[]): string {
  const explicit = args.find((arg) => arg.startsWith('--date='))?.slice('--date='.length)
  const date = explicit ?? NEW_YORK_DATE.format(new Date())
  const parsed = new Date(`${date}T12:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || Number.isNaN(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`无效日期：${date}，请使用 --date=YYYY-MM-DD`)
  }
  return date
}

function percentage(value: number): string {
  return `${(value * 100).toFixed(2)}%`
}

const date = requestedDate(process.argv.slice(2))
const db = openSignalDatabase()
try {
  const ruleVersion = getShadowReportRuleVersion(db, date)
  const report = analyzeShadowCanary(
    date,
    listShadowCanaryRows(db, date, { ruleVersion }),
    getShadowCanaryPriorStates(db, date, { ruleVersion }),
  )
  const lines = [
    `M2 影子运行报告（${report.date}，America/New_York）`,
    `状态：${report.status}`,
    `迁移建议：${report.releaseRecommendation}`,
    `规则 cohort：${ruleVersion ?? 'NONE'}`,
    '',
    `当日记录：${report.metrics.totalRows}`,
    `常规时段记录：${report.metrics.regularSessionRows}`,
    `有效周期：${report.metrics.evaluationCycles}`,
    `三资产完整周期：${report.metrics.completeEvaluationCycles}`,
    `资产覆盖：${report.metrics.assetCoverage}/3`,
    `错误率：${percentage(report.metrics.errorRate)}`,
    `方向差异率：${percentage(report.metrics.directionDifferenceRate)}`,
    `阶段差异率：${percentage(report.metrics.stageDifferenceRate)}`,
    `质量门控记录：${report.metrics.qualityGatedCount}`,
    `质量门控率：${percentage(report.metrics.qualityGatedRate)}`,
    `门控期间违规确认：${report.metrics.unsafeConfirmationCount}`,
    `观察跨度：${report.metrics.observedSpanMinutes.toFixed(1)} 分钟`,
    '',
    '判定原因：',
    ...report.reasons.map((reason) => `- ${reason}`),
    '',
    '证据限制：',
    ...report.evidenceLimitations.map((limitation) => `- ${limitation}`),
  ]
  console.log(lines.join('\n'))
  if (report.status === 'INSUFFICIENT_DATA') process.exitCode = 3
  else if (report.status !== 'READY_FOR_REVIEW') process.exitCode = 2
} finally {
  db.close()
}
