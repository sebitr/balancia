CREATE TABLE "deleted_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"timezone" text NOT NULL,
	"deleted_by_user_id" uuid NOT NULL,
	"deleter_place_id" uuid,
	"deleted_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "group_snapshots" ALTER COLUMN "group_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "group_snapshots" ADD COLUMN "deleted_group_id" uuid;--> statement-breakpoint
ALTER TABLE "deleted_groups" ADD CONSTRAINT "deleted_groups_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deleted_groups_user_idx" ON "deleted_groups" USING btree ("deleted_by_user_id");--> statement-breakpoint
CREATE INDEX "deleted_groups_expires_idx" ON "deleted_groups" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "group_snapshots" ADD CONSTRAINT "group_snapshots_deleted_group_id_deleted_groups_id_fk" FOREIGN KEY ("deleted_group_id") REFERENCES "public"."deleted_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_snapshots_deleted_group_idx" ON "group_snapshots" USING btree ("deleted_group_id","taken_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "group_snapshots" ADD CONSTRAINT "group_snapshots_one_holder" CHECK (num_nonnulls("group_snapshots"."group_id", "group_snapshots"."deleted_group_id") = 1);