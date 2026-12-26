CREATE TABLE "mount_shots" (
	"frame_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	"mount_url" text NOT NULL,
	"build_id" text NOT NULL,
	"png" text NOT NULL,
	"taken_at" bigint NOT NULL,
	"changed_by" text NOT NULL,
	CONSTRAINT "mount_shots_frame_id_mount_url_build_id_pk" PRIMARY KEY("frame_id","mount_url","build_id")
);
