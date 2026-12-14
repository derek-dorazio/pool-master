-- #3183: a team's name is unique in its league, case ignored, as a contest entry's name is among
-- its team's entries (#3151). "Eagles" and "eagles" could both exist in one league.

CREATE EXTENSION IF NOT EXISTS citext;

-- First, any teams of one league whose names match once trimmed and case ignored keep the earliest
-- team's name; each later one takes a number after the name, or its id when another team of the
-- league already holds that name, so the trim and the index below always succeed. This runs before
-- the trim: trimming "Eagles " while "Eagles" exists would break today's case-sensitive index.
-- The id fallback can make a name longer than a rename accepts; it should never fire, and a
-- commissioner would shorten it on the next save.
WITH ranked AS (
  SELECT "id", btrim("name") AS "trimmed",
    row_number() OVER (PARTITION BY "league_id", lower(btrim("name")) ORDER BY "created_at", "id") AS "place"
  FROM "squads"
)
UPDATE "squads" AS later
SET "name" = CASE
  WHEN EXISTS (
    SELECT 1 FROM "squads" AS holder
    WHERE holder."league_id" = later."league_id"
      AND lower(btrim(holder."name")) = lower(ranked."trimmed" || ' ' || ranked."place")
  ) THEN ranked."trimmed" || ' (' || later."id" || ')'
  ELSE ranked."trimmed" || ' ' || ranked."place"
END
FROM ranked
WHERE ranked."id" = later."id" AND ranked."place" > 1;

-- Then names are stored trimmed (a create and a rename trim). No two teams of a league now match
-- once trimmed, so this cannot collide.
UPDATE "squads" SET "name" = btrim("name") WHERE "name" <> btrim("name");

-- AlterTable
ALTER TABLE "squads" ALTER COLUMN "name" SET DATA TYPE CITEXT;
