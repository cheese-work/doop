ALTER TABLE "canvases" ADD COLUMN "deleted_at" bigint;--> statement-breakpoint
ALTER TABLE "canvases" ADD COLUMN "deleted_by" text;