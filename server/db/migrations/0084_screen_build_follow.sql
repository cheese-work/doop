ALTER TABLE "github_connections" ADD COLUMN IF NOT EXISTS "build_branch" text;--> statement-breakpoint
ALTER TABLE "github_connections" ADD COLUMN IF NOT EXISTS "build_sha" text;