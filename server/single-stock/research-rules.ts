import { createHash } from 'node:crypto'

import { NYSE_CALENDAR_VERSION } from '../market/nyse-calendar.ts'

export const RESEARCH_RULE_VERSION = 'single-stock-forward-v1' as const
export const OUTCOME_METHOD_VERSION = 'close-to-close-adjusted-v1' as const

export interface ResearchRuleSnapshot {
  readonly version: typeof RESEARCH_RULE_VERSION
  readonly outcomeMethodVersion: typeof OUTCOME_METHOD_VERSION
  readonly calendarVersion: typeof NYSE_CALENDAR_VERSION
  readonly horizons: readonly [5, 20]
  readonly minimumDescriptiveSamples: 20
  readonly sensitivityThresholds: Readonly<{
    relativeStrength20dPct: readonly [0, 5]
    relativeVolume20d: readonly [1, 1.2]
  }>
}

export function buildResearchRuleSnapshot(): ResearchRuleSnapshot {
  return Object.freeze({
    version: RESEARCH_RULE_VERSION,
    outcomeMethodVersion: OUTCOME_METHOD_VERSION,
    calendarVersion: NYSE_CALENDAR_VERSION,
    horizons: Object.freeze([5, 20]) as readonly [5, 20],
    minimumDescriptiveSamples: 20,
    sensitivityThresholds: Object.freeze({
      relativeStrength20dPct: Object.freeze([0, 5]) as readonly [0, 5],
      relativeVolume20d: Object.freeze([1, 1.2]) as readonly [1, 1.2],
    }),
  })
}

export function hashResearchSnapshot(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(sortJsonValue(value))
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Readonly<Record<string, unknown>>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, sortJsonValue(nested)]),
  )
}

