CREATE TABLE "ask_pairs" (
	"id" text PRIMARY KEY NOT NULL,
	"canvas_id" text NOT NULL,
	"taken_at" bigint NOT NULL,
	"before" "bytea" NOT NULL,
	"after" "bytea" NOT NULL,
	"bounds" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ask_pairs" ADD CONSTRAINT "ask_pairs_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ask_pairs_canvas_time" ON "ask_pairs" USING btree ("canvas_id","taken_at");