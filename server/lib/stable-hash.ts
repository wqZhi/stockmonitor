import { createHash } from 'node:crypto'

/**
 * Content hash of a rule snapshot, stable across key ordering.
 *
 * Versioned rules are compared by hash across runs and across engines, so two snapshots
 * that differ only in the order their keys happen to serialise must not read as a rule
 * change. Object keys are sorted before hashing; arrays keep their order because order
 * is meaningful in a universe manifest.
 */
export function stableHash(value: unknown): string {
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
      .map(([key, entry]) => [key, sortJsonValue(entry)]),
  )
}
