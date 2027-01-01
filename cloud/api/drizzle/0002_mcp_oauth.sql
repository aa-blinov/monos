ALTER TABLE "mcp_api_tokens" ADD COLUMN IF NOT EXISTS "scopes" text DEFAULT 'mcp:read mcp:write mcp:admin' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_clients" (
	"client_id" text PRIMARY KEY NOT NULL,
	"client_secret_hash" text,
	"client_name" text NOT NULL,
	"redirect_uris_json" text NOT NULL,
	"grant_types_json" text NOT NULL,
	"response_types_json" text NOT NULL,
	"token_endpoint_auth_method" text NOT NULL,
	"scope" text NOT NULL,
	"client_uri" text,
	"logo_uri" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_challenge_method" text NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"used_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_oauth_codes_user" ON "oauth_codes" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"client_name" text NOT NULL,
	"access_token_hash" text NOT NULL,
	"refresh_token_hash" text,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"access_expires_at" bigint NOT NULL,
	"refresh_expires_at" bigint,
	"created_at" bigint NOT NULL,
	"last_used_at" bigint,
	"rotated_at" bigint,
	"revoked_at" bigint,
	CONSTRAINT "oauth_tokens_access_token_hash_unique" UNIQUE("access_token_hash"),
	CONSTRAINT "oauth_tokens_refresh_token_hash_unique" UNIQUE("refresh_token_hash")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_oauth_tokens_user" ON "oauth_tokens" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_oauth_tokens_grant" ON "oauth_tokens" USING btree ("grant_id");
