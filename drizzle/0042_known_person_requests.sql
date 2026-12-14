ALTER TYPE "public"."notification_category" ADD VALUE 'invitations';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'invitation.received';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'invitation.declined';--> statement-breakpoint
ALTER TABLE "guest_invitations" ADD COLUMN "invited_user_id" uuid;--> statement-breakpoint
ALTER TABLE "guest_invitations" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest_invitations" ADD CONSTRAINT "guest_invitations_invited_user_id_users_id_fk" FOREIGN KEY ("invited_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_invitations_invited_user_idx" ON "guest_invitations" USING btree ("invited_user_id");