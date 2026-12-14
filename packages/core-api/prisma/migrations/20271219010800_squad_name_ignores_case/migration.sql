-- #3183: a team's name is unique in its league, case ignored, as a contest entry's name is among
-- its team's entries (#3151). "Eagles" and "eagles" could both exist in one league.

CREATE EXTENSION IF NOT EXISTS citext;

-- Names are stored trimmed (a create and a rename trim).
UPDATE "squads" SET "name" = btrim("name") WHERE "name" <> btrim("name");

-- Any teams of one league whose names match, case ignored, keep the earliest team's name; each
-- later one takes a number after the name, or its id when another team of the league already
-- holds that name, so the index below always builds.
WITH ranked AS (
  SELECT "id", "league_id", "name",
    row_number() OVER (PARTITION BY "league_id", lower("name") ORDER BY "created_at", "id") AS "place"
  FROM "squads"
)
UPDATE "squads" AS later
SET "name" = CASE
  WHEN EXISTS (
    SELECT 1 FROM "squads" AS holder
    WHERE holder."league_id" = later."league_id"
      AND lower(holder."name") = lower(ranked."name" || ' ' || ranked."place")
  ) THEN ranked."name" || ' (' || later."id" || ')'
  ELSE ranked."name" || ' ' || ranked."place"
END
FROM ranked
WHERE ranked."id" = later."id" AND ranked."place" > 1;

-- AlterTable
ALTER TABLE "squads" ALTER COLUMN "name" SET DATA TYPE CITEXT;
