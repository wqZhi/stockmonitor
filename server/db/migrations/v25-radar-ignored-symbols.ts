import type { DatabaseSync } from 'node:sqlite'

export const RADAR_IGNORED_SYMBOL_SCHEMA_VERSION = 25

/**
 * Symbols the user has dismissed from the candidate list.
 *
 * Unlike every other radar table this one is **not** a ledger, and deliberately carries
 * no append-only triggers: dismissing a name is attention management, not a research
 * record, and a dismissal you cannot undo would make the button too costly to press —
 * which would leave the list showing the same two dozen names forever, the exact failure
 * the button exists to prevent.
 *
 * Nothing here feeds scoring or outcomes. A dismissed symbol is still ranked, still
 * recorded in `radar_rankings`, and still contributes to the forward sample; it is only
 * hidden from this reader's view.
 */
export function applyRadarIgnoredSymbolMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS radar_ignored_symbols (
      symbol TEXT PRIMARY KEY CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 10),
      ignored_at TEXT NOT NULL CHECK (
        datetime(ignored_at) IS NOT NULL AND substr(ignored_at, -1) = 'Z'
      )
    );
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(RADAR_IGNORED_SYMBOL_SCHEMA_VERSION, '2026-09-11T00:00:00.000Z')
}
