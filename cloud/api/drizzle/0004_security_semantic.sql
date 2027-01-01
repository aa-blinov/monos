ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_secret" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_enabled_at" bigint;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_recovery_codes_json" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_passkeys" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"public_key_spki" text NOT NULL,
	"algorithm" integer NOT NULL,
	"sign_count" bigint DEFAULT 0 NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"transports_json" text DEFAULT '[]' NOT NULL,
	"created_at" bigint NOT NULL,
	"last_used_at" bigint,
	CONSTRAINT "user_passkeys_credential_id_unique" UNIQUE("credential_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_user_passkeys_user" ON "user_passkeys" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_challenges" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_id" text,
	"payload_json" text DEFAULT '{}' NOT NULL,
	"expires_at" bigint NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_auth_challenges_expires" ON "auth_challenges" USING btree ("expires_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "e2ee_keyrings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"wrapped_by_passphrase_json" text NOT NULL,
	"wrapped_by_recovery_json" text NOT NULL,
	"recovery_hint" text DEFAULT '' NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "note_embeddings" (
	"note_id" text PRIMARY KEY NOT NULL,
	"vault_id" text NOT NULL,
	"indexed_version" text NOT NULL,
	"model" text DEFAULT 'local-v1' NOT NULL,
	"dims" integer DEFAULT 128 NOT NULL,
	"vector_json" text NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_note_embeddings_vault" ON "note_embeddings" USING btree ("vault_id");
