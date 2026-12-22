ALTER TABLE "component_revisions" ADD COLUMN IF NOT EXISTS "render_rev" integer;--> statement-breakpoint
ALTER TABLE "components" ADD COLUMN IF NOT EXISTS "render_rev" integer;