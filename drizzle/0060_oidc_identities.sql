ALTER TYPE "public"."oauth_provider" ADD VALUE 'oidc';--> statement-breakpoint
DROP INDEX "oauth_identities_provider_subject_unique";--> statement-breakpoint
ALTER TABLE "oauth_identities" ADD COLUMN "issuer" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_identities_provider_issuer_subject_unique" ON "oauth_identities" USING btree ("provider","issuer","subject");--> statement-breakpoint
ALTER TABLE "oauth_identities" ADD CONSTRAINT "oauth_identities_issuer_check" CHECK (("oauth_identities"."provider" = 'apple') = ("oauth_identities"."issuer" = ''));