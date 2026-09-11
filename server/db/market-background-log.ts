import type { DatabaseSync } from 'node:sqlite'

import type { FearGreedReading } from '../providers/cnn-fear-greed.ts'

export interface BackgroundReading {
  readonly readingAt: string
  readonly observedAt: string
  readonly value: number
  readonly rating: string
}

/**
 * Records one Fear & Greed observation, ignoring a timestamp already stored.
 *
 * The dashboard rebuilds on every request while CNN updates roughly daily, so the same
 * reading arrives many times; `INSERT OR IGNORE` keeps one row per published timestamp
 * rather than one per page load. Recording is best-effort — a failure here must never
 * interrupt building the dashboard.
 */
export function recordFearGreedReading(
  db: DatabaseSync,
  reading: FearGreedReading | undefined,
  observedAt: Date,
): boolean {
  if (!reading || !Number.isFinite(reading.value) || reading.value < 0 || reading.value > 100) return false
  const readingAt = new Date(Date.parse(reading.timestamp))
  if (Number.isNaN(readingAt.getTime())) return false
  try {
    const result = db.prepare(`
      INSERT OR IGNORE INTO market_background_readings (source, reading_at, observed_at, value, rating)
      VALUES ('CNN_FEAR_GREED', ?, ?, ?, ?)
    `).run(readingAt.toISOString(), observedAt.toISOString(), reading.value, reading.rating.slice(0, 64))
    return Number(result.changes) > 0
  } catch {
    return false
  }
}

export function listFearGreedHistory(db: DatabaseSync, limit = 500): readonly BackgroundReading[] {
  return db.prepare(`
    SELECT reading_at AS readingAt, observed_at AS observedAt, value, rating
    FROM market_background_readings WHERE source = 'CNN_FEAR_GREED'
    ORDER BY reading_at DESC LIMIT ?
  `).all(limit) as unknown as readonly BackgroundReading[]
}
