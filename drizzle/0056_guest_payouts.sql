ALTER TYPE "public"."activity_action" ADD VALUE 'participant.payouts_updated' BEFORE 'guest_link.created';--> statement-breakpoint
ALTER TABLE "payout_addresses" DROP CONSTRAINT "payout_addresses_pkey";--> statement-breakpoint
ALTER TABLE "payout_addresses" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payout_methods" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payout_addresses" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "payout_addresses" ADD COLUMN "participant_id" uuid;--> statement-breakpoint
ALTER TABLE "payout_methods" ADD COLUMN "participant_id" uuid;--> statement-breakpoint
ALTER TABLE "payout_addresses" ADD CONSTRAINT "payout_addresses_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_methods" ADD CONSTRAINT "payout_methods_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payout_addresses_user_unique" ON "payout_addresses" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_addresses_participant_unique" ON "payout_addresses" USING btree ("participant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_methods_participant_method_unique" ON "payout_methods" USING btree ("participant_id","method");--> statement-breakpoint
ALTER TABLE "payout_addresses" ADD CONSTRAINT "payout_addresses_one_owner" CHECK (num_nonnulls("payout_addresses"."user_id", "payout_addresses"."participant_id") = 1);--> statement-breakpoint
ALTER TABLE "payout_methods" ADD CONSTRAINT "payout_methods_one_owner" CHECK (num_nonnulls("payout_methods"."user_id", "payout_methods"."participant_id") = 1);