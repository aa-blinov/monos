CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_note_index_trgm
  ON note_index
  USING gin ((path || ' ' || fts_title || ' ' || fts_tags || ' ' || body_text) gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_attachment_text_trgm
  ON attachment_text
  USING gin (extracted_text gin_trgm_ops);
