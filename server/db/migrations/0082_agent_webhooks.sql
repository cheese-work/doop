ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "canvas_id" text;--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "created_by_agent" text;
