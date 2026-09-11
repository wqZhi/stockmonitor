import { openSignalDatabase } from '../server/db/database.ts'
import {
  getLatestShadowSchedulerRun,
  listStaleShadowSchedulerRuns,
} from '../server/db/shadow-scheduler-log.ts'
import { getNyseSessionWindow, getNyseTradingDay } from '../server/market/nyse-calendar.ts'
import { hasCompleteShadowSample, isShadowWorkerHealthy } from '../server/market/shadow-health.ts'

const STALE_AFTER_MILLISECONDS = 2 * 60_000
const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const now = new Date()
const date = NEW_YORK_DATE.format(now)
const day = getNyseTradingDay(date)
const window = getNyseSessionWindow(date)
const inSession = window !== undefined
  && now.getTime() >= Date.parse(window.openAt)
  && now.getTime() < Date.parse(window.closeAt)
const staleBefore = new Date(now.getTime() - STALE_AFTER_MILLISECONDS).toISOString()
const db = openSignalDatabase()

try {
  const latest = getLatestShadowSchedulerRun(db)
  const staleRuns = listStaleShadowSchedulerRuns(db, staleBefore)
  const latestAgeSeconds = latest
    ? Math.max(0, Math.floor((now.getTime() - Date.parse(latest.heartbeatAt)) / 1_000))
    : undefined
  const latestCompletedSample = hasCompleteShadowSample(latest)
  const healthy = isShadowWorkerHealthy({
    inSession,
    latest,
    latestAgeSeconds,
    staleRunCount: staleRuns.length,
  })
  const lines = [
    `M2 Shadow Worker 健康检查（${now.toISOString()}）`,
    `状态：${healthy ? 'HEALTHY' : 'UNHEALTHY'}`,
    `NYSE：${day.status}/${day.sessionType}${inSession ? '（交易时段内）' : ''}`,
    `日历版本：${day.calendarVersion}`,
    `最新周期：${latest?.cycleKey ?? 'NONE'}`,
    `最新结果：${latest?.status ?? 'NONE'}`,
    `完整发布：${latestCompletedSample ? 'YES' : 'NO'}`,
    `行情水位：${latest?.inputWatermark ?? 'NONE'}`,
    `心跳年龄：${latestAgeSeconds === undefined ? 'UNKNOWN' : `${latestAgeSeconds}s`}`,
    `失联运行：${staleRuns.length}`,
  ]
  console.log(lines.join('\n'))
  if (!healthy) process.exitCode = 2
} finally {
  db.close()
}
