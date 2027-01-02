CREATE TABLE "figma_jobs" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL,
  "canvas_id" text NOT NULL CONSTRAINT "figma_jobs_canvas_id_canvases_id_fk" REFERENCES "canvases" ("id") ON DELETE CASCADE,
  "input" jsonb NOT NULL,
  "manifest" jsonb,
  "frames" jsonb NOT NULL DEFAULT '[]',
  "state" text NOT NULL DEFAULT 'queued',
  "attempts" integer NOT NULL DEFAULT 0,
  "updated_at" bigint NOT NULL,
  "retry_at" bigint,
  "error" text,
  "recovery" text,
  "lease" text,
  "lease_until" bigint
);
--> statement-breakpoint
CREATE INDEX "figma_jobs_owner_canvas" ON "figma_jobs" ("user_id", "canvas_id", "updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "figma_jobs_worker" ON "figma_jobs" (("lease" IS NOT NULL)) WHERE "lease" IS NOT NULL;
