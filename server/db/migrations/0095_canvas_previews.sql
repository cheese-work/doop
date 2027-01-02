ALTER TABLE "canvases" ADD COLUMN IF NOT EXISTS "thumbnail_frame_id" text;--> statement-breakpoint
ALTER TABLE "canvases" ADD COLUMN IF NOT EXISTS "preview_frame_id" text;