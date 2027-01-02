DROP INDEX IF EXISTS "feedback_canvas_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "tasks_canvas_idx";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_open_idx" ON "tasks" USING btree ("canvas_id") WHERE "tasks"."ended_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_canvas_idx" ON "feedback" USING btree ("canvas_id","at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_canvas_idx" ON "tasks" USING btree ("canvas_id","started_at");