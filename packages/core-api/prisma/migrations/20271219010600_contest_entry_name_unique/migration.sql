-- #3151: an entry's name is unique among its team's entries in a contest, case ignored, and the
-- database holds it. The service checked it in code over the entries it had read, so two renames
-- sent at once both passed the check and both wrote.

CREATE EXTENSION IF NOT EXISTS citext;

-- Names are stored trimmed (a rename trims; a new entry is named "<team> <number>").
UPDATE "contest_entries" SET "name" = btrim("name") WHERE "name" <> btrim("name");

-- Any duplicates already written (case ignored) keep the earliest entry's name; each later one
-- takes its entry number after the name, or its id when another entry of the team already holds
-- that name, so the index below always builds.
UPDATE "contest_entries" AS later
SET "name" = CASE
  WHEN EXISTS (
    SELECT 1 FROM "contest_entries" AS holder
    WHERE holder."contest_id" = later."contest_id"
      AND holder."squad_id" = later."squad_id"
      AND lower(holder."name") = lower(later."name" || ' (' || later."entry_number" || ')')
  ) THEN later."name" || ' (' || later."id" || ')'
  ELSE later."name" || ' (' || later."entry_number" || ')'
END
WHERE EXISTS (
  SELECT 1 FROM "contest_entries" AS earlier
  WHERE earlier."contest_id" = later."contest_id"
    AND earlier."squad_id" = later."squad_id"
    AND lower(earlier."name") = lower(later."name")
    AND earlier."entry_number" < later."entry_number"
);

-- AlterTable
ALTER TABLE "contest_entries" ALTER COLUMN "name" SET DATA TYPE CITEXT;

-- CreateIndex
CREATE UNIQUE INDEX "contest_entries_contest_id_squad_id_name_key" ON "contest_entries"("contest_id", "squad_id", "name");
