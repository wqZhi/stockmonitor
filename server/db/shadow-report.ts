import type { DatabaseSync } from 'node:sqlite'

import type { CoreAssetId, SignalStage } from '../../src/types.ts'
import type { ShadowCanaryPriorStates, ShadowCanaryRow } from '../market/shadowCanary.ts'

interface StoredShadowCanaryRow extends Omit<ShadowCanaryRow, 'asset' | 'confirmationAllowed'> {
  readonly asset: string
  readonly confirmationAllowed: number
}

interface ShadowReportOptions {
  readonly includeDashboard?: boolean
  readonly ruleVersion?: string
}

const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const NEW_YORK_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function newYorkDayStart(date: string): string {
  const assumedUtc = Date.parse(`${date}T00:00:00.000Z`)
  const parts = Object.fromEntries(
    NEW_YORK_PARTS.formatToParts(new Date(assumedUtc)).map((part) => [part.type, part.value]),
  )
  const representedAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  )
  return new Date(assumedUtc - (representedAsUtc - assumedUtc)).toISOString()
}

function newYorkRegularSessionStart(date: string): string {
  return new Date(Date.parse(newYorkDayStart(date)) + (9 * 60 + 30) * 60_000).toISOString()
}

export function listShadowCanaryRows(
  db: DatabaseSync,
  date: string,
  options: ShadowReportOptions = {},
): readonly ShadowCanaryRow[] {
  const approximateMidnight = Date.parse(`${date}T00:00:00.000Z`)
  if (!Number.isFinite(approximateMidnight)) return []
  const lowerBound = new Date(approximateMidnight - 6 * 60 * 60_000).toISOString()
  const upperBound = new Date(approximateMidnight + 30 * 60 * 60_000).toISOString()
  const effectiveRuleVersion = options.ruleVersion
    ?? (options.includeDashboard ? undefined : getShadowReportRuleVersion(db, date))
  const schedulerFilter = options.includeDashboard ? '' : `
    AND se.evaluation_source = 'SCHEDULER'
    AND se.scheduler_run_id IN (
      SELECT id FROM shadow_scheduler_runs WHERE status = 'COMPLETED'
    )`
  const ruleFilter = effectiveRuleVersion === undefined ? '' : ' AND se.rule_version = ?'
  const rows = db.prepare(`
    SELECT
      se.evaluated_at AS evaluatedAt,
      COALESCE(sr.input_watermark, 'dashboard:' || se.evaluated_at) AS inputWatermark,
      se.asset,
      se.legacy_direction AS legacyDirection,
      se.legacy_stage AS legacyStage,
      se.candidate_direction AS candidateDirection,
      se.candidate_stage AS candidateStage,
      se.evaluation_status AS evaluationStatus,
      se.data_quality_status AS dataQualityStatus,
      se.confirmation_allowed AS confirmationAllowed
    FROM shadow_evaluations se
    LEFT JOIN shadow_scheduler_runs sr ON sr.id = se.scheduler_run_id
    WHERE se.evaluated_at >= ? AND se.evaluated_at < ?
    ${schedulerFilter}
    ${ruleFilter}
    ORDER BY se.evaluated_at ASC, se.asset ASC
  `).all(lowerBound, upperBound, ...(effectiveRuleVersion === undefined ? [] : [effectiveRuleVersion])) as unknown as readonly StoredShadowCanaryRow[]

  return rows
    .filter((row) => NEW_YORK_DATE.format(new Date(row.evaluatedAt)) === date)
    .map((row) => ({
      ...row,
      confirmationAllowed: row.confirmationAllowed === 1,
    }))
}

export function getShadowCanaryPriorStates(
  db: DatabaseSync,
  date: string,
  options: ShadowReportOptions = {},
): ShadowCanaryPriorStates {
  const regularSessionStart = newYorkRegularSessionStart(date)
  const effectiveRuleVersion = options.ruleVersion
    ?? (options.includeDashboard ? undefined : getShadowReportRuleVersion(db, date))
  const schedulerFilter = options.includeDashboard ? '' : `
    AND evaluation_source = 'SCHEDULER'
    AND scheduler_run_id IN (
      SELECT id FROM shadow_scheduler_runs WHERE status = 'COMPLETED'
    )`
  const ruleFilter = effectiveRuleVersion === undefined ? '' : ' AND rule_version = ?'
  return Object.fromEntries(
    (['SPY', 'QQQ', 'SMH'] as const).flatMap((asset) => {
      const row = db.prepare(`
        SELECT candidate_stage AS stage
        FROM shadow_evaluations
        WHERE asset = ? AND evaluation_status = 'COMPUTED' AND evaluated_at < ?
        ${schedulerFilter}
        ${ruleFilter}
        ORDER BY evaluated_at DESC, id DESC
        LIMIT 1
      `).get(asset, regularSessionStart, ...(effectiveRuleVersion === undefined ? [] : [effectiveRuleVersion])) as { readonly stage: SignalStage } | undefined
      return row ? [[asset, row.stage] as const] : []
    }),
  )
}

export function getShadowReportRuleVersion(db: DatabaseSync, date: string): string | undefined {
  const approximateMidnight = Date.parse(`${date}T00:00:00.000Z`)
  if (!Number.isFinite(approximateMidnight)) return undefined
  const lowerBound = new Date(approximateMidnight - 6 * 60 * 60_000).toISOString()
  const upperBound = new Date(approximateMidnight + 30 * 60 * 60_000).toISOString()
  const rows = db.prepare(`SELECT rule_version AS ruleVersion, scheduled_at AS observedAt
    FROM shadow_scheduler_runs
    WHERE scheduled_at >= ? AND scheduled_at < ?
    ORDER BY scheduled_at DESC, id DESC`).all(lowerBound, upperBound) as unknown as ReadonlyArray<{
      readonly ruleVersion: string
      readonly observedAt: string
    }>
  return rows.find((row) => NEW_YORK_DATE.format(new Date(row.observedAt)) === date)?.ruleVersion
}
