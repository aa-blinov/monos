CREATE TABLE "app_kv" (
	"key" text PRIMARY KEY NOT NULL,
	"value_json" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attachment_text" (
	"vault_id" text NOT NULL,
	"blob_id" text NOT NULL,
	"extracted_text" text NOT NULL,
	"status" text NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "attachment_text_vault_id_blob_id_pk" PRIMARY KEY("vault_id","blob_id")
);
--> statement-breakpoint
CREATE TABLE "attachment_trash" (
	"vault_id" text NOT NULL,
	"batch_id" text NOT NULL,
	"deleted_at" bigint NOT NULL,
	"items_json" text NOT NULL,
	CONSTRAINT "attachment_trash_vault_id_batch_id_pk" PRIMARY KEY("vault_id","batch_id")
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"path" text NOT NULL,
	"name" text NOT NULL,
	"blob_id" text NOT NULL,
	"size" bigint NOT NULL,
	"mime" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"meta_json" text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "codes" (
	"id" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"email" text NOT NULL,
	"user_id" text,
	"code_hash" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"used_at" bigint,
	"created_at" bigint
);
--> statement-breakpoint
CREATE TABLE "folder_configs" (
	"vault_id" text NOT NULL,
	"path" text NOT NULL,
	"icon" text,
	"color" text,
	CONSTRAINT "folder_configs_vault_id_path_pk" PRIMARY KEY("vault_id","path")
);
--> statement-breakpoint
CREATE TABLE "folder_public_shares" (
	"token" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"folder_path" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"allow_copy" boolean DEFAULT true NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint,
	"password_hash" text,
	"lang" text DEFAULT 'ru' NOT NULL,
	"custom_domain" text
);
--> statement-breakpoint
CREATE TABLE "folder_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_vault_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"owner_email" text NOT NULL,
	"folder_path" text NOT NULL,
	"target_user_id" text NOT NULL,
	"target_email" text NOT NULL,
	"permission" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"vault_id" text NOT NULL,
	"path" text NOT NULL,
	CONSTRAINT "folders_vault_id_path_pk" PRIMARY KEY("vault_id","path")
);
--> statement-breakpoint
CREATE TABLE "inbound_email_tokens" (
	"user_id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"folder" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "inbound_email_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "mcp_api_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" bigint NOT NULL,
	"last_used_at" bigint,
	"revoked_at" bigint,
	CONSTRAINT "mcp_api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "mcp_audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token_id" text,
	"token_name" text,
	"method" text NOT NULL,
	"tool_name" text,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_tokens" (
	"user_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"token_hash" text,
	"token_prefix" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"note_id" text NOT NULL,
	"parent_id" text,
	"author_user_id" text NOT NULL,
	"author_email" text NOT NULL,
	"quote" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"resolved_at" bigint,
	"resolved_by" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note_index" (
	"note_id" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"path" text NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"tags_json" text NOT NULL,
	"props_json" text NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"favorite" boolean DEFAULT false NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"date" text,
	"due" text,
	"todo" boolean DEFAULT false NOT NULL,
	"todo_completed" boolean DEFAULT false NOT NULL,
	"tasks_open" integer DEFAULT 0 NOT NULL,
	"tasks_done" integer DEFAULT 0 NOT NULL,
	"source_url" text,
	"excerpt" text NOT NULL,
	"links_json" text NOT NULL,
	"attachment_refs_json" text NOT NULL,
	"indexed_version" text NOT NULL,
	"fts_title" text DEFAULT '' NOT NULL,
	"fts_tags" text DEFAULT '' NOT NULL,
	"body_text" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note_shares" (
	"token" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"note_id" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint,
	"password_hash" text,
	"lang" text DEFAULT 'ru' NOT NULL,
	CONSTRAINT "note_shares_note_id_unique" UNIQUE("note_id")
);
--> statement-breakpoint
CREATE TABLE "note_user_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_vault_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"owner_email" text NOT NULL,
	"note_id" text NOT NULL,
	"target_user_id" text NOT NULL,
	"target_email" text NOT NULL,
	"permission" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note_versions" (
	"seq" serial PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"note_id" text NOT NULL,
	"version" text NOT NULL,
	"created_at" bigint NOT NULL,
	"summary" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"path" text NOT NULL,
	"current_version" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"color" text,
	"last_opened" bigint
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"actor_email" text DEFAULT '' NOT NULL,
	"note_id" text,
	"note_title" text DEFAULT '' NOT NULL,
	"share_id" text,
	"note_share_id" text,
	"folder_path" text DEFAULT '' NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"read_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
CREATE TABLE "sent_reminders" (
	"vault_id" text NOT NULL,
	"note_id" text NOT NULL,
	"due_value" text NOT NULL,
	"sent_at" bigint NOT NULL,
	CONSTRAINT "sent_reminders_vault_id_note_id_due_value_pk" PRIMARY KEY("vault_id","note_id","due_value")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"id" text NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"created_at" bigint,
	"last_seen_at" bigint,
	"user_agent" text,
	CONSTRAINT "sessions_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "trashed_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"original_path" text NOT NULL,
	"current_version" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"deleted_at" bigint NOT NULL,
	"color" text,
	"last_opened" bigint
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"verified_at" bigint,
	"created_at" bigint,
	"disabled_at" bigint,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "vault_kv" (
	"vault_id" text NOT NULL,
	"key" text NOT NULL,
	"value_json" text NOT NULL,
	CONSTRAINT "vault_kv_vault_id_key_pk" PRIMARY KEY("vault_id","key")
);
--> statement-breakpoint
CREATE TABLE "vaults" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "vaults_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_vault_id_vaults_id_fk" FOREIGN KEY ("vault_id") REFERENCES "public"."vaults"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_attachment_trash_vault" ON "attachment_trash" USING btree ("vault_id","deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_attachments_vault_path" ON "attachments" USING btree ("vault_id","path");--> statement-breakpoint
CREATE INDEX "idx_attachments_vault" ON "attachments" USING btree ("vault_id","path");--> statement-breakpoint
CREATE INDEX "idx_codes_purpose_hash" ON "codes" USING btree ("purpose","code_hash");--> statement-breakpoint
CREATE INDEX "idx_codes_user_purpose" ON "codes" USING btree ("user_id","purpose");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_folder_public_shares_path" ON "folder_public_shares" USING btree ("vault_id","folder_path");--> statement-breakpoint
CREATE INDEX "idx_folder_public_shares_vault" ON "folder_public_shares" USING btree ("vault_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_folder_public_shares_domain" ON "folder_public_shares" USING btree ("custom_domain") WHERE "folder_public_shares"."custom_domain" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_folder_shares_unique" ON "folder_shares" USING btree ("owner_vault_id","folder_path","target_user_id");--> statement-breakpoint
CREATE INDEX "idx_folder_shares_owner" ON "folder_shares" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "idx_folder_shares_target" ON "folder_shares" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "idx_mcp_api_tokens_user" ON "mcp_api_tokens" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_mcp_audit_user_created" ON "mcp_audit_log" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_mcp_tokens_hash" ON "mcp_tokens" USING btree ("token_hash") WHERE "mcp_tokens"."token_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_note_comments_note" ON "note_comments" USING btree ("vault_id","note_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_note_index_vault" ON "note_index" USING btree ("vault_id");--> statement-breakpoint
CREATE INDEX "idx_note_shares_vault" ON "note_shares" USING btree ("vault_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_note_user_shares_unique" ON "note_user_shares" USING btree ("owner_vault_id","note_id","target_user_id");--> statement-breakpoint
CREATE INDEX "idx_note_user_shares_owner" ON "note_user_shares" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "idx_note_user_shares_target" ON "note_user_shares" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "idx_note_user_shares_note" ON "note_user_shares" USING btree ("owner_vault_id","note_id");--> statement-breakpoint
CREATE INDEX "idx_note_versions_lookup" ON "note_versions" USING btree ("vault_id","note_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_notes_vault_path" ON "notes" USING btree ("vault_id","path");--> statement-breakpoint
CREATE INDEX "idx_notes_vault_updated" ON "notes" USING btree ("vault_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "idx_notifications_user_created" ON "notifications" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "idx_push_subs_user" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_sessions_user" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_trashed_notes_vault" ON "trashed_notes" USING btree ("vault_id","deleted_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_single_owner" ON "users" USING btree ("role") WHERE "users"."role" = 'owner';
