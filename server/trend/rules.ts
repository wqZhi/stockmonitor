import { createHash } from 'node:crypto'

import type { TrendDimension } from './domain.ts'

export const TREND_RULE_VERSION = 'price-trend-shadow-v1' as const

export interface TrendUniverseManifest {
  readonly version: 'price-trend-universe-v1'
  readonly candidates: readonly string[]
  readonly benchmarks: readonly ['SPY', 'SMH']
}

export interface TrendRuleSnapshot {
  readonly version: typeof TREND_RULE_VERSION
  readonly minimumAlignedSessions: 65
  readonly confirmationSessions: 3
  readonly dimensions: readonly TrendDimension[]
  readonly structure: Readonly<{ fastSessions: 20; slowSessions: 50; slopeLookbackSessions: 5 }>
  readonly relativeStrength: Readonly<{ lookbackSessions: 20; minimumExcessReturnPct: 0 }>
  readonly volume: Readonly<{ lookbackSessions: 20; minimumRelativeVolume: 0.9; minimumUpVolumeShare: 0.55 }>
  readonly breadth: Readonly<{ slowSessions: 50; minimumPeers: 3; minimumPassingShare: 0.6 }>
  readonly extension: Readonly<{ minimumPriceToSlowAverage: 1.2 }>
}

export const TREND_UNIVERSE_V1: TrendUniverseManifest = deepFreeze({
  version: 'price-trend-universe-v1',
  candidates: [
    'ADI', 'AMD', 'AMAT', 'ARM', 'ASML', 'AVGO', 'INTC', 'KLAC', 'LRCX', 'MCHP',
    'MPWR', 'MRVL', 'MU', 'NVDA', 'NXPI', 'ON', 'QCOM', 'TSM', 'TXN', 'WDC',
  ],
  benchmarks: ['SPY', 'SMH'],
})

export function buildTrendRuleSnapshot(): TrendRuleSnapshot {
  return deepFreeze({
    version: TREND_RULE_VERSION,
    minimumAlignedSessions: 65,
    confirmationSessions: 3,
    dimensions: ['STRUCTURE', 'RELATIVE_STRENGTH', 'VOLUME', 'BREADTH'],
    structure: { fastSessions: 20, slowSessions: 50, slopeLookbackSessions: 5 },
    relativeStrength: { lookbackSessions: 20, minimumExcessReturnPct: 0 },
    volume: { lookbackSessions: 20, minimumRelativeVolume: 0.9, minimumUpVolumeShare: 0.55 },
    breadth: { slowSessions: 50, minimumPeers: 3, minimumPassingShare: 0.6 },
    extension: { minimumPriceToSlowAverage: 1.2 },
  })
}

export const PRICE_TREND_MANIFEST = TREND_UNIVERSE_V1
export const PRICE_TREND_RULES = buildTrendRuleSnapshot()
export const PRICE_TREND_MANIFEST_HASH = stableHash(PRICE_TREND_MANIFEST)
export const PRICE_TREND_RULES_HASH = stableHash(PRICE_TREND_RULES)

export function hashTrendSnapshot(value: unknown): string {
  return stableHash(value)
}

export function stableHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

function stableStringify(value: unknown): string {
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

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}
