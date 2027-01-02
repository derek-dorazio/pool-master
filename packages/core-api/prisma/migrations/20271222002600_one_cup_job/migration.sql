-- One job per cup (#4542): CROWN_DUE_CUPS also flags a crowned cup whose contest was corrected, so
-- FLAG_CROWNED_CUP_CORRECTION goes. Its rows are job history alone; one still waiting is queued
-- again by the next correction.
DELETE FROM "background_jobs" WHERE "type" = 'FLAG_CROWNED_CUP_CORRECTION';

-- The new type is built from the values the old one holds, not from a list written here, so it
-- never brings back a value that another migration dropped.
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";

DO $$
DECLARE
  labels text;
BEGIN
  SELECT string_agg(quote_literal("enumlabel"), ', ' ORDER BY "enumsortorder")
    INTO labels
    FROM "pg_enum"
   WHERE "enumtypid" = '"PrismaBackgroundJobType_old"'::regtype
     AND "enumlabel" <> 'FLAG_CROWNED_CUP_CORRECTION';
  EXECUTE 'CREATE TYPE "PrismaBackgroundJobType" AS ENUM (' || labels || ')';
END $$;

ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING ("type"::text::"PrismaBackgroundJobType");

DROP TYPE "PrismaBackgroundJobType_old";
