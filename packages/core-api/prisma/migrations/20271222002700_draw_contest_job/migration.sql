-- One job draws any contest still undrawn at its lock (#4560): DRAW_CONTEST takes the place of
-- DRAW_SQUARES_BOARD and DRAW_SWEEPSTAKES. Their rows become its rows: the payload is the same
-- ({ contestId }), so a waiting one runs as it stands.

-- The new type is built from the values the old one holds, not from a list written here, so it
-- never brings back a value that another migration dropped.
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";

DO $$
DECLARE
  labels text;
BEGIN
  SELECT string_agg(quote_literal(CASE WHEN "enumlabel" = 'DRAW_SQUARES_BOARD' THEN 'DRAW_CONTEST' ELSE "enumlabel" END), ', ' ORDER BY "enumsortorder")
    INTO labels
    FROM "pg_enum"
   WHERE "enumtypid" = '"PrismaBackgroundJobType_old"'::regtype
     AND "enumlabel" <> 'DRAW_SWEEPSTAKES';
  EXECUTE 'CREATE TYPE "PrismaBackgroundJobType" AS ENUM (' || labels || ')';
END $$;

ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING (
  CASE "type"::text
    WHEN 'DRAW_SQUARES_BOARD' THEN 'DRAW_CONTEST'
    WHEN 'DRAW_SWEEPSTAKES' THEN 'DRAW_CONTEST'
    ELSE "type"::text
  END::"PrismaBackgroundJobType"
);

DROP TYPE "PrismaBackgroundJobType_old";
