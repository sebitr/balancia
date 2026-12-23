ALTER TABLE "users" ADD COLUMN "first_session_at" timestamp with time zone;--> statement-breakpoint
--
-- Every account that existed before the stamp counts as entered. Sessions are
-- deleted once they expire, so nothing in the database separates an account
-- left alone for a season from a signup nobody finished, and the two mistakes
-- do not weigh the same. Reading an idle account as unfinished lets the next
-- signup at its address have it. Reading an unfinished signup as entered costs
-- the person who began it one refusal: the mail already sent to them still
-- works, and a sign-in code or a password reset opens the account for whoever
-- reads the inbox.
--
-- The day the account was made stands in for a day nobody recorded.
--
UPDATE "users" SET "first_session_at" = "created_at";
