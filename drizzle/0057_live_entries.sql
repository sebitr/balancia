CREATE TABLE "live_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"state" text NOT NULL,
	"entity" text,
	"entity_id" uuid,
	"details" jsonb,
	"seq" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "live_entries_state_known" CHECK ("live_entries"."state" IN ('adding', 'editing', 'saved', 'ended'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "shares_live_entries" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "live_entries" ADD CONSTRAINT "live_entries_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_entries" ADD CONSTRAINT "live_entries_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "live_entries_group_idx" ON "live_entries" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "live_entries_participant_idx" ON "live_entries" USING btree ("participant_id");--> statement-breakpoint
CREATE INDEX "live_entries_expires_idx" ON "live_entries" USING btree ("expires_at");