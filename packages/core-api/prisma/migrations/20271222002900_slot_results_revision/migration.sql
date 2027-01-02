-- One settle job for every cause (#4476, #4553): a Season slot carries the revision its results
-- must be settled at, and each contest's covered slot the revision its settle last took the slot
-- in at. A slot a contest holds at a lower revision is settled again by the ordinary settle, so a
-- re-settle is a run of SETTLE_SLOT_CONTESTS and the three re-settle job types retire.

ALTER TABLE "sport_league_season_competition_slots"
  ADD COLUMN "results_revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "results_revised_at" TIMESTAMPTZ;
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_results_revision_check" CHECK (
  "results_revision" >= 0 AND ("results_revision" = 0) = ("results_revised_at" IS NULL)
);

ALTER TABLE "contest_season_slots" ADD COLUMN "settled_results_revision" INTEGER;
ALTER TABLE "contest_season_slots" ADD CONSTRAINT "contest_season_slots_settled_results_revision_check" CHECK ("settled_results_revision" >= 0);

-- What has settled already was settled at revision 0: every covered slot of a completed contest,
-- and a slot a running contest holds standings or a game count for.
UPDATE "contest_season_slots" AS slot SET "settled_results_revision" = 0
WHERE slot."counted_game_count" IS NOT NULL
   OR EXISTS (SELECT 1 FROM "contests" WHERE "contests"."id" = slot."contest_id" AND "contests"."status" = 'COMPLETED')
   OR EXISTS (SELECT 1 FROM "contest_entry_slot_standings" WHERE "contest_entry_slot_standings"."contest_season_slot_id" = slot."id");

-- When a Re-settle last settled a contest again was read only by the retired re-settle jobs.
ALTER TABLE "contests" DROP COLUMN "resettled_at";

-- The root admins' email about a slot settled again is once per slot and results revision, where
-- it was once per time asked. An email already recorded keeps a number no revision takes.
ALTER TABLE "email_subject_slot_resettles" ADD COLUMN "results_revision" INTEGER;
UPDATE "email_subject_slot_resettles" AS subject SET "results_revision" = -numbered."n"
FROM (
  SELECT "email_message_id", row_number() OVER (PARTITION BY "template_key", "recipient_key", "season_slot_id" ORDER BY "requested_at", "email_message_id") AS "n"
  FROM "email_subject_slot_resettles"
) AS numbered
WHERE numbered."email_message_id" = subject."email_message_id";
ALTER TABLE "email_subject_slot_resettles" ALTER COLUMN "results_revision" SET NOT NULL;
DROP INDEX "email_subject_slot_resettles_template_key_recipient_key_sea_key";
ALTER TABLE "email_subject_slot_resettles" DROP COLUMN "requested_at";
CREATE UNIQUE INDEX "email_subject_slot_resettles_template_key_recipient_key_sea_key" ON "email_subject_slot_resettles"("template_key", "recipient_key", "season_slot_id", "results_revision");

-- The three re-settle job types retire. Their rows go with them: a slot one of them had still to
-- settle again is settled again by a root admin's Re-settle of it.
DELETE FROM "background_jobs" WHERE "type" IN ('RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS');

-- Postgres drops no enum value, so the type is rebuilt from the values it holds now, less these.
-- Read from the database, not listed here, so other changes to the job types apply in either order.
DO $$
DECLARE
  kept text;
BEGIN
  SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) INTO kept
  FROM pg_enum
  WHERE enumtypid = '"PrismaBackgroundJobType"'::regtype
    AND enumlabel NOT IN ('RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS');

  ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
  EXECUTE format('CREATE TYPE "PrismaBackgroundJobType" AS ENUM (%s)', kept);
  ALTER TABLE "background_jobs"
    ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING ("type"::text::"PrismaBackgroundJobType");
  DROP TYPE "PrismaBackgroundJobType_old";
END $$;
