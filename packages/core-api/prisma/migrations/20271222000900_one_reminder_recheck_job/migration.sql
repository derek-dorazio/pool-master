-- One job rechecks entry reminders, its payload saying which contests (#4476, #4551):
-- RECHECK_EVENT_REMINDERS becomes RECHECK_REMINDERS and RECHECK_ALL_REMINDERS goes.

ALTER TYPE "PrismaBackgroundJobType" RENAME VALUE 'RECHECK_EVENT_REMINDERS' TO 'RECHECK_REMINDERS';

-- Rows of either old type hold a payload the one type does not read.
DELETE FROM "background_jobs" WHERE "type"::text IN ('RECHECK_REMINDERS', 'RECHECK_ALL_REMINDERS');

-- Postgres drops no enum value, so the type is rebuilt from the values it holds now, less the one.
-- Read from the database, not listed here, so other changes to the job types apply in either order.
DO $$
DECLARE
  kept text;
BEGIN
  SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) INTO kept
  FROM pg_enum
  WHERE enumtypid = '"PrismaBackgroundJobType"'::regtype AND enumlabel <> 'RECHECK_ALL_REMINDERS';

  ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
  EXECUTE format('CREATE TYPE "PrismaBackgroundJobType" AS ENUM (%s)', kept);
  ALTER TABLE "background_jobs"
    ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING ("type"::text::"PrismaBackgroundJobType");
  DROP TYPE "PrismaBackgroundJobType_old";
END $$;
