-- One job refreshes an event's slot dates, locks and tiebreaker games (#4550, epic #4476):
-- REFRESH_EVENT_DERIVATIONS takes the place of REFRESH_SEASON_SLOT_DATES, REFRESH_EVENT_LOCKS and
-- REFRESH_SLOT_TIEBREAKERS.

-- Rows of the retired types go: nothing runs them any more. What a waiting one would have worked
-- out, the event's next write works out.
DELETE FROM "background_jobs" WHERE "type" IN ('REFRESH_SEASON_SLOT_DATES', 'REFRESH_EVENT_LOCKS', 'REFRESH_SLOT_TIEBREAKERS');

-- PostgreSQL drops an enum value only by building the type again. The new type is built from the
-- values the old one holds, not from a list written here: other job types retire in the same
-- weeks, and a written list would bring back one that another migration dropped.
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";

DO $$
DECLARE
  labels text;
BEGIN
  SELECT string_agg(quote_literal(CASE WHEN "enumlabel" = 'REFRESH_SLOT_TIEBREAKERS' THEN 'REFRESH_EVENT_DERIVATIONS' ELSE "enumlabel" END), ', ' ORDER BY "enumsortorder")
    INTO labels
    FROM "pg_enum"
   WHERE "enumtypid" = '"PrismaBackgroundJobType_old"'::regtype
     AND "enumlabel" NOT IN ('REFRESH_SEASON_SLOT_DATES', 'REFRESH_EVENT_LOCKS');
  EXECUTE 'CREATE TYPE "PrismaBackgroundJobType" AS ENUM (' || labels || ')';
END $$;

ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING ("type"::text::"PrismaBackgroundJobType");

DROP TYPE "PrismaBackgroundJobType_old";
