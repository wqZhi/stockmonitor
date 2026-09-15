import type { DatabaseSync } from 'node:sqlite'

export const RADAR_CHECK_CLOSE_SCHEMA_VERSION = 27

/**
 * Records the close the daily exit check actually evaluated against.
 *
 * The capture scorecard needs a current price for every open holding, and the ranking
 * snapshot only carries prices for symbols still on today's list — a holding that has
 * since dropped off would be counted as unpriced forever. The exit check already fetches
 * that symbol's bars every day, so the price is in hand; it was simply being discarded.
 *
 * Nullable by design: a check that could not be performed has no close, and recording a
 * stale one would make an unguarded position look measured. Additive column, existing
 * rows keep NULL.
 */
export function applyRadarCheckCloseMigration(database: DatabaseSync): void {
  const columns = database.prepare("SELECT name FROM pragma_table_info('radar_commitment_checks')")
    .all() as unknown as readonly { readonly name: string }[]
  if (columns.some((column) => column.name === 'close_price')) return
  database.exec(`
    ALTER TABLE radar_commitment_checks
    ADD COLUMN close_price REAL CHECK (close_price IS NULL OR close_price > 0);
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_CHECK_CLOSE_SCHEMA_VERSION, '2026-09-15T00:00:00.000Z')
}
