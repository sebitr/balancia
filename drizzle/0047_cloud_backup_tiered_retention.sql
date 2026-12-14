--
-- Tiered retention for cloud backup (docs/design/group-snapshots.md §4.2).
--
-- Every destination that already exists keeps the rule its owner chose, the
-- newest `keep_last`, and is offered tiers on its card. So the column is added
-- with `count` as its default, which is what fills in the rows already there,
-- and only then is the default moved to `tiered`, for destinations made from
-- now on. Adding it with `tiered` straight away, as drizzle-kit wrote it, would
-- have switched everybody at once.
--
CREATE TYPE "public"."backup_retention" AS ENUM('count', 'tiered');--> statement-breakpoint
ALTER TABLE "backup_destinations" ADD COLUMN "retention" "backup_retention" DEFAULT 'count' NOT NULL;--> statement-breakpoint
ALTER TABLE "backup_destinations" ALTER COLUMN "retention" SET DEFAULT 'tiered';
