-- #3060: "Results corrected" is told to a contest's commissioners at most once per slot per US
-- Eastern day, however often the feed corrects the slot and it re-settles by itself. Its subject
-- was the contest and the Re-settle's contest job; it becomes the contest, the slot and the day.

ALTER TABLE "email_subject_contest_resettles" ADD COLUMN "season_slot_id" UUID;
ALTER TABLE "email_subject_contest_resettles" ADD COLUMN "day" DATE;

-- Rows already recorded take the slot from their contest job's payload and the day from when the
-- email was recorded, in US Eastern time.
UPDATE "email_subject_contest_resettles" AS subject
SET "season_slot_id" = (job."payload"->>'seasonSlotId')::uuid,
    "day" = (message."created_at" AT TIME ZONE 'America/New_York')::date
FROM "background_jobs" AS job, "email_messages" AS message
WHERE job."id" = subject."background_job_id" AND message."id" = subject."email_message_id";

-- Two Re-settles of one slot on one day told a commissioner twice: the earlier email keeps the
-- subject, so the key below holds. The emails themselves stay.
DELETE FROM "email_subject_contest_resettles" AS later
USING "email_subject_contest_resettles" AS earlier, "email_messages" AS later_message, "email_messages" AS earlier_message
WHERE later."template_key" = earlier."template_key"
  AND later."recipient_key" = earlier."recipient_key"
  AND later."contest_id" = earlier."contest_id"
  AND later."season_slot_id" = earlier."season_slot_id"
  AND later."day" = earlier."day"
  AND later_message."id" = later."email_message_id"
  AND earlier_message."id" = earlier."email_message_id"
  AND (later_message."created_at", later."email_message_id") > (earlier_message."created_at", earlier."email_message_id");

-- A row whose slot or day could not be read (none expected) has no subject to keep.
DELETE FROM "email_subject_contest_resettles" WHERE "season_slot_id" IS NULL OR "day" IS NULL;

ALTER TABLE "email_subject_contest_resettles" ALTER COLUMN "season_slot_id" SET NOT NULL;
ALTER TABLE "email_subject_contest_resettles" ALTER COLUMN "day" SET NOT NULL;

-- DropForeignKey
ALTER TABLE "email_subject_contest_resettles" DROP CONSTRAINT "email_subject_contest_resettles_background_job_id_fkey";

-- DropIndex
DROP INDEX "email_subject_contest_resettles_background_job_id_idx";

-- DropIndex
DROP INDEX "email_subject_contest_resettles_template_key_recipient_key__key";

ALTER TABLE "email_subject_contest_resettles" DROP COLUMN "background_job_id";

-- CreateIndex
CREATE INDEX "email_subject_contest_resettles_season_slot_id_idx" ON "email_subject_contest_resettles"("season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_resettles_template_key_recipient_key__key" ON "email_subject_contest_resettles"("template_key", "recipient_key", "contest_id", "season_slot_id", "day");

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
