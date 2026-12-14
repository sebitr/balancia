CREATE TYPE "public"."place_merge_status" AS ENUM('awaiting_owner', 'awaiting_account', 'done', 'undone', 'declined');--> statement-breakpoint
ALTER TYPE "public"."activity_action" ADD VALUE 'participant.merged' BEFORE 'guest_link.created';--> statement-breakpoint
ALTER TYPE "public"."activity_action" ADD VALUE 'participant.merge_undone' BEFORE 'guest_link.created';--> statement-breakpoint
CREATE TABLE "place_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"kept_participant_id" uuid NOT NULL,
	"merged_participant_id" uuid NOT NULL,
	"account_user_id" uuid NOT NULL,
	"started_by_user_id" uuid,
	"owner_user_id" uuid,
	"status" "place_merge_status" NOT NULL,
	"conflict" boolean DEFAULT false NOT NULL,
	"previous_name" text NOT NULL,
	"kept_name" text NOT NULL,
	"record" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "settlements" DROP CONSTRAINT "settlements_distinct_parties";--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "between_own_places" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "place_merges" ADD CONSTRAINT "place_merges_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_merges" ADD CONSTRAINT "place_merges_kept_participant_id_participants_id_fk" FOREIGN KEY ("kept_participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_merges" ADD CONSTRAINT "place_merges_merged_participant_id_participants_id_fk" FOREIGN KEY ("merged_participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_merges" ADD CONSTRAINT "place_merges_account_user_id_users_id_fk" FOREIGN KEY ("account_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_merges" ADD CONSTRAINT "place_merges_started_by_user_id_users_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_merges" ADD CONSTRAINT "place_merges_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "place_merges_group_idx" ON "place_merges" USING btree ("group_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "place_merges_kept_idx" ON "place_merges" USING btree ("kept_participant_id");--> statement-breakpoint
CREATE INDEX "place_merges_merged_idx" ON "place_merges" USING btree ("merged_participant_id");--> statement-breakpoint
CREATE INDEX "place_merges_account_idx" ON "place_merges" USING btree ("account_user_id");--> statement-breakpoint
CREATE INDEX "place_merges_started_by_idx" ON "place_merges" USING btree ("started_by_user_id");--> statement-breakpoint
CREATE INDEX "place_merges_owner_idx" ON "place_merges" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "place_merges_created_idx" ON "place_merges" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "place_merges_waiting_idx" ON "place_merges" USING btree ("group_id") WHERE "place_merges"."status" IN ('awaiting_owner', 'awaiting_account');--> statement-breakpoint
ALTER TABLE "participants" ADD CONSTRAINT "participants_merged_into_id_participants_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."participants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "participants_merged_into_idx" ON "participants" USING btree ("merged_into_id");--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_distinct_parties" CHECK ("settlements"."from_participant_id" <> "settlements"."to_participant_id" OR "settlements"."between_own_places");