import type { DatabaseSync } from 'node:sqlite'

export const RADAR_SYMBOL_NAME_SCHEMA_VERSION = 29

/**
 * Current issuer name per symbol, refreshed on every ranking run.
 *
 * Unlike `radar_rankings.company_name`, which records what a symbol was called on that
 * session and is frozen with the rest of the row, this is a lookup that is expected to
 * change — Cree became Wolfspeed, Facebook became Meta. Modelling the name as a property
 * of the symbol rather than of the session is what makes it correct to overwrite, and
 * also what lets already-recorded sessions display a name at all: their rows were written
 * before the column existed and can never be updated.
 *
 * Deliberately mutable: no append-only triggers, because a stale name is a wrong name
 * rather than a historical fact. The point-in-time record lives in the ranking row.
 */
export function applyRadarSymbolNameMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_symbol_names (
      symbol TEXT PRIMARY KEY CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      company_name TEXT NOT NULL CHECK (length(trim(company_name)) BETWEEN 1 AND 200),
      updated_at TEXT NOT NULL CHECK (
        datetime(updated_at) IS NOT NULL AND substr(updated_at, -1) = 'Z'
      )
    );
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_SYMBOL_NAME_SCHEMA_VERSION, '2026-09-15T00:00:00.000Z')
}
