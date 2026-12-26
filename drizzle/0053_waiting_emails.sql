-- Emails about what is still waiting unread. Every notification that exists now
-- is left with no `email_due_at`, which is what keeps the first run after an
-- upgrade from writing to everybody about old news.
ALTER TABLE "notification_preferences" ADD COLUMN "email_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "email_due_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "notifications_email_due_idx" ON "notifications" USING btree ("email_due_at") WHERE "notifications"."email_due_at" IS NOT NULL;--> statement-breakpoint
-- Last, because every signed-in request reads this table and the lock is held
-- until the migration commits. The language stays null until each person signs
-- in again: nothing here knows what anybody's browser asks for.
ALTER TABLE "users" ADD COLUMN "last_shown_locale" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notification_emails_after" timestamp with time zone;
