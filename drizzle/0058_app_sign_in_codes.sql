CREATE TABLE "app_sign_in_codes" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_sign_in_codes" ADD CONSTRAINT "app_sign_in_codes_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_sign_in_codes" ADD CONSTRAINT "app_sign_in_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_sign_in_codes_hash_unique" ON "app_sign_in_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "app_sign_in_codes_expires_idx" ON "app_sign_in_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "app_sign_in_codes_user_idx" ON "app_sign_in_codes" USING btree ("user_id");