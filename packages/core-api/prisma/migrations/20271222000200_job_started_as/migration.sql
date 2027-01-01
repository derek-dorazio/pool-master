-- A job states why it was queued (#4476, #4529): a run of its schedule, a person's own request for
-- this work, or a follow-up to a change. The door that builds the request states it. With the type's
-- `rerunBy` it says who runs a failed job again.

CREATE TYPE "PrismaJobStartedAs" AS ENUM ('SCHEDULE_RUN', 'OWN_REQUEST', 'FOLLOW_UP');

ALTER TABLE "background_jobs" ADD COLUMN "started_as" "PrismaJobStartedAs";

-- Rows from before the column hold what their trigger implied. This is the one place that is
-- worked out from the trigger: from here on the door says it.
UPDATE "background_jobs" SET "started_as" = (CASE "trigger"::text
  WHEN 'SCHEDULE' THEN 'SCHEDULE_RUN'
  WHEN 'ADMIN' THEN 'OWN_REQUEST'
  WHEN 'COMMISSIONER' THEN 'OWN_REQUEST'
  ELSE 'FOLLOW_UP'
END)::"PrismaJobStartedAs";

ALTER TABLE "background_jobs" ALTER COLUMN "started_as" SET NOT NULL;
