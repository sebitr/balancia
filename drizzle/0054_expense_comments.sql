ALTER TYPE "public"."notification_category" ADD VALUE 'comments';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'comment.created';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'comment.mentioned';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'comment.replied';--> statement-breakpoint
CREATE TABLE "expense_comment_reactions" (
	"comment_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_comment_reactions_comment_id_participant_id_emoji_pk" PRIMARY KEY("comment_id","participant_id","emoji")
);
--> statement-breakpoint
CREATE TABLE "expense_comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"author_participant_id" uuid,
	"body" text NOT NULL,
	"reply_to_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"deleted_by_participant_id" uuid,
	CONSTRAINT "expense_comments_body_not_blank" CHECK (btrim("expense_comments"."body") <> '')
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "comments_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "expense_comment_reactions" ADD CONSTRAINT "expense_comment_reactions_comment_id_expense_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."expense_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_comment_reactions" ADD CONSTRAINT "expense_comment_reactions_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_comments" ADD CONSTRAINT "expense_comments_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_comments" ADD CONSTRAINT "expense_comments_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_comments" ADD CONSTRAINT "expense_comments_author_participant_id_participants_id_fk" FOREIGN KEY ("author_participant_id") REFERENCES "public"."participants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_comments" ADD CONSTRAINT "expense_comments_reply_to_id_expense_comments_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."expense_comments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_comments" ADD CONSTRAINT "expense_comments_deleted_by_participant_id_participants_id_fk" FOREIGN KEY ("deleted_by_participant_id") REFERENCES "public"."participants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_comment_reactions_participant_idx" ON "expense_comment_reactions" USING btree ("participant_id");--> statement-breakpoint
CREATE INDEX "expense_comments_expense_created_idx" ON "expense_comments" USING btree ("expense_id","created_at");--> statement-breakpoint
CREATE INDEX "expense_comments_group_idx" ON "expense_comments" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "expense_comments_author_idx" ON "expense_comments" USING btree ("author_participant_id");--> statement-breakpoint
CREATE INDEX "expense_comments_deleted_by_idx" ON "expense_comments" USING btree ("deleted_by_participant_id");--> statement-breakpoint
CREATE INDEX "expense_comments_reply_to_idx" ON "expense_comments" USING btree ("reply_to_id");--> statement-breakpoint
CREATE INDEX "expense_comments_deleted_idx" ON "expense_comments" USING btree ("deleted_at") WHERE "expense_comments"."deleted_at" IS NOT NULL;