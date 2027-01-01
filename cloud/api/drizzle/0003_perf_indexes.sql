DROP INDEX IF EXISTS "idx_attachments_vault";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_folder_public_shares_vault";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_attachments_vault_blob" ON "attachments" USING btree ("vault_id","blob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_attachments_vault_updated" ON "attachments" USING btree ("vault_id","updated_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_folder_public_shares_vault_created" ON "folder_public_shares" USING btree ("vault_id","created_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notes_vault_last_opened" ON "notes" USING btree ("vault_id","last_opened" DESC NULLS LAST,"updated_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notes_vault_created" ON "notes" USING btree ("vault_id","created_at" DESC,"id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notes_vault_path_pattern" ON "notes" USING btree ("vault_id","path" text_pattern_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_index_vault_path_pattern" ON "note_index" USING btree ("vault_id","path" text_pattern_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_index_vault_category" ON "note_index" USING btree ("vault_id","category");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_index_vault_favorite" ON "note_index" USING btree ("vault_id","note_id") WHERE "favorite" = true;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_index_vault_pinned" ON "note_index" USING btree ("vault_id","note_id") WHERE "pinned" = true;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_index_vault_due" ON "note_index" USING btree ("vault_id","due") WHERE "due" IS NOT NULL AND "locked" = false AND "todo_completed" = false;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_index_vault_tasks" ON "note_index" USING btree ("vault_id","note_id") WHERE "due" IS NOT NULL OR "todo" = true OR "tasks_open" > 0 OR "tasks_done" > 0;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notifications_user_unread" ON "notifications" USING btree ("user_id","created_at" DESC) WHERE "read_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_comments_open" ON "note_comments" USING btree ("vault_id","note_id") WHERE "parent_id" IS NULL AND "resolved_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_comments_parent" ON "note_comments" USING btree ("vault_id","parent_id") WHERE "parent_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_attachment_text_vault_ok" ON "attachment_text" USING btree ("vault_id") WHERE "status" = 'ok';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sessions_expires" ON "sessions" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_codes_expires" ON "codes" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_codes_active_invites" ON "codes" USING btree ("expires_at" DESC) WHERE "purpose" = 'invite' AND "used_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_oauth_codes_expires" ON "oauth_codes" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_oauth_tokens_refresh_expires" ON "oauth_tokens" USING btree ("refresh_expires_at") WHERE "revoked_at" IS NULL AND "rotated_at" IS NULL;
