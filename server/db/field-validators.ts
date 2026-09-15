/**
 * Shared field guards for the append-only radar tables.
 *
 * These throw rather than coerce. Every table that uses them is immutable once written,
 * so a silently defaulted date or an empty reason cannot be corrected afterwards — it has
 * to be right on the way in or not written at all.
 */
const DEFAULT_TEXT_LIMIT = 4000

export function requireText(value: string, field: string, limit = DEFAULT_TEXT_LIMIT): string {
  const trimmed = value?.trim() ?? ''
  if (trimmed.length === 0) throw new Error(`${field} is required`)
  if (trimmed.length > limit) throw new Error(`${field} must be at most ${limit} characters`)
  return trimmed
}

export function requireIsoInstant(value: string, field: string): string {
  if (typeof value !== 'string' || !value.endsWith('Z') || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be an ISO instant ending in Z`)
  }
  return value
}

export function requireSessionDate(value: string, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error(`${field} must be a YYYY-MM-DD session date`)
  }
  return value
}
