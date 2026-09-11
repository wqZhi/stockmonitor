import type { DatabaseSync } from 'node:sqlite'

export const OPPORTUNITY_FEEDBACK_SCHEMA_VERSION = 17

export function applyOpportunityFeedbackMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS opportunity_feedback (
      request_id TEXT PRIMARY KEY CHECK (
        length(request_id) = 36
        AND request_id GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[1-5][0-9a-f][0-9a-f][0-9a-f]-[89ab][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
      ),
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id),
      rating TEXT NOT NULL CHECK (rating IN ('USEFUL', 'NOISY', 'MISLEADING')),
      created_at TEXT NOT NULL CHECK (
        datetime(created_at) IS NOT NULL AND length(created_at) >= 20
        AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'
        AND created_at NOT GLOB '*[^0-9TZ:.-]*'
      )
    );
    CREATE INDEX IF NOT EXISTS idx_opportunity_feedback_opportunity_created
      ON opportunity_feedback(opportunity_id, created_at DESC, request_id DESC);
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_feedback_no_update
    BEFORE UPDATE ON opportunity_feedback
    BEGIN SELECT RAISE(ABORT, 'opportunity feedback is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_opportunity_feedback_no_delete
    BEFORE DELETE ON opportunity_feedback
    BEGIN SELECT RAISE(ABORT, 'opportunity feedback is append-only'); END;
  `)
  database.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
    .run(OPPORTUNITY_FEEDBACK_SCHEMA_VERSION, '2026-08-20T00:00:00.000Z')
}
