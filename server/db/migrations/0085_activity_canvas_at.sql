DROP INDEX IF EXISTS "activity_canvas_idx";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "activity_canvas_at_idx" ON "activity" USING btree ("canvas_id","at");