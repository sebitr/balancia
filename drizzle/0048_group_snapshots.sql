ALTER TYPE "public"."activity_action" ADD VALUE 'group.copied' BEFORE 'reminder.sent';--> statement-breakpoint
CREATE TABLE "group_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"covers_day" date NOT NULL,
	"content_hash" text NOT NULL,
	"byte_size" integer NOT NULL,
	"format_version" integer NOT NULL,
	"entry_count" integer NOT NULL,
	"data" "bytea" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "guest_invitations" ADD COLUMN "copy_of" jsonb;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "group_snapshots_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "group_snapshots_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "group_snapshots" ADD CONSTRAINT "group_snapshots_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_snapshots_group_taken_idx" ON "group_snapshots" USING btree ("group_id","taken_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "group_snapshots_group_day_idx" ON "group_snapshots" USING btree ("group_id","covers_day");--> statement-breakpoint
--
-- The bytes are gzipped already, so PostgreSQL's own compression of large
-- values would spend time finding nothing to gain. EXTERNAL keeps them out of
-- line, as it would anyway, without trying.
--
ALTER TABLE "group_snapshots" ALTER COLUMN "data" SET STORAGE EXTERNAL;
