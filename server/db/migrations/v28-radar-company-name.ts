import type { DatabaseSync } from 'node:sqlite'

export const RADAR_COMPANY_NAME_SCHEMA_VERSION = 28

/**
 * Stores the issuer name alongside each ranked symbol.
 *
 * The name is already in the asset list the ranking run fetches and was simply being
 * discarded. A list of bare tickers asks the reader to recognise 209 four-letter codes
 * from memory, which is a real barrier to using the page rather than a cosmetic one.
 *
 * Additive and nullable: sessions recorded before this column exists keep NULL, and a
 * missing name renders as the ticker rather than as a blank.
 */
export function applyRadarCompanyNameMigration(database: DatabaseSync): void {
  const columns = database.prepare("SELECT name FROM pragma_table_info('radar_rankings')")
    .all() as unknown as readonly { readonly name: string }[]
  if (columns.some((column) => column.name === 'company_name')) return
  database.exec(`
    ALTER TABLE radar_rankings
    ADD COLUMN company_name TEXT CHECK (company_name IS NULL OR length(company_name) <= 200);
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_COMPANY_NAME_SCHEMA_VERSION, '2026-09-15T00:00:00.000Z')
}
