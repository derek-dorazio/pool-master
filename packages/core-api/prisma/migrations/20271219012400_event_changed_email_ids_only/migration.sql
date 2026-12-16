-- #3039: the event changed email job carries ids only. A move's email tells only the start the
-- event moved to (Derek, 2026-12-16), so its outbox key no longer holds the start it moved from.
-- The telling job's id keys it instead: a retry tells no one twice, and a later move back to a
-- start told before is a new job, so it is told again. A row told before this (QA only) gets an
-- id no job has, so it keeps the start it told (#1735 reads it) and blocks no later move.

DROP INDEX "email_subject_contest_event_reschedules_template_key_recipi_key";

ALTER TABLE "email_subject_contest_event_reschedules" DROP COLUMN "previous_start",
ADD COLUMN "background_job_id" UUID;

UPDATE "email_subject_contest_event_reschedules" SET "background_job_id" = gen_random_uuid();

ALTER TABLE "email_subject_contest_event_reschedules" ALTER COLUMN "background_job_id" SET NOT NULL;

CREATE UNIQUE INDEX "email_subject_contest_event_reschedules_template_key_recipi_key" ON "email_subject_contest_event_reschedules"("template_key", "recipient_key", "contest_id", "sport_event_id", "background_job_id");
