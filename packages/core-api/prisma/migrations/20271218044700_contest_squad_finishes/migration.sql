-- 20b (#2022): LeagueYearFinish becomes ContestSquadFinish, one squad's finish in one settled
-- contest. Its league and championship year are held by a key scoped to its contest, its own
-- settled time goes (the contest's settledAt is the one completion time), and squares write none.

-- A contest that settled before Contest.settledAt was kept takes the time its finishes were first
-- settled, the time the finish rows recorded for it; nothing is guessed for one with no finish.
UPDATE "contests" AS c
SET "settled_at" = f."first_settled_at"
FROM (
  SELECT "contest_id", MIN("settled_at") AS "first_settled_at"
  FROM "league_year_finishes"
  GROUP BY "contest_id"
) AS f
WHERE c."id" = f."contest_id" AND c."settled_at" IS NULL;

-- A squares contest writes no finish: its rows go.
DELETE FROM "league_year_finishes" AS f
USING "contests" AS c
WHERE c."id" = f."contest_id" AND c."contest_type" = 'SQUARES';

-- A row whose contest has no settled standings left to rebuild it from, or whose league or year
-- disagrees with its contest's, or whose squad is another league's, is deleted and listed. No
-- value is guessed.
DO $$
DECLARE
  gone RECORD;
BEGIN
  FOR gone IN
    SELECT f."id", f."contest_id", f."squad_id"
    FROM "league_year_finishes" AS f
    JOIN "contests" AS c ON c."id" = f."contest_id"
    JOIN "squads" AS q ON q."id" = f."squad_id"
    WHERE c."league_id" <> f."league_id"
       OR q."league_id" <> f."league_id"
       OR c."championship_year" <> f."year"
       OR NOT EXISTS (SELECT 1 FROM "contest_entry_standings" AS s WHERE s."contest_id" = f."contest_id")
  LOOP
    RAISE NOTICE 'Deleted finish % (contest %, squad %): no standings to rebuild it from, or its league or year disagrees with its contest or squad', gone."id", gone."contest_id", gone."squad_id";
    DELETE FROM "league_year_finishes" WHERE "id" = gone."id";
  END LOOP;
END $$;

-- The rename.
ALTER TABLE "league_year_finishes" RENAME TO "contest_squad_finishes";
ALTER TABLE "contest_squad_finishes" RENAME COLUMN "year" TO "championship_year";
ALTER TABLE "contest_squad_finishes" DROP COLUMN "settled_at";
ALTER TABLE "contest_squad_finishes" RENAME CONSTRAINT "league_year_finishes_pkey" TO "contest_squad_finishes_pkey";
ALTER INDEX "league_year_finishes_contest_id_squad_id_key" RENAME TO "contest_squad_finishes_contest_id_squad_id_key";
ALTER INDEX "league_year_finishes_league_id_year_idx" RENAME TO "contest_squad_finishes_league_id_championship_year_idx";
ALTER TABLE "contest_squad_finishes" RENAME CONSTRAINT "league_year_finishes_league_id_fkey" TO "contest_squad_finishes_league_id_fkey";

-- The key scoped to the contest replaces the plain one.
CREATE UNIQUE INDEX "contests_id_league_id_championship_year_key" ON "contests"("id", "league_id", "championship_year");
ALTER TABLE "contest_squad_finishes" DROP CONSTRAINT "league_year_finishes_contest_id_fkey";
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_contest_fkey" FOREIGN KEY ("contest_id", "league_id", "championship_year") REFERENCES "contests"("id", "league_id", "championship_year") ON DELETE CASCADE ON UPDATE CASCADE;

-- The key scoped to the league replaces the plain squad one (#2335).
CREATE UNIQUE INDEX "squads_id_league_id_key" ON "squads"("id", "league_id");
ALTER TABLE "contest_squad_finishes" DROP CONSTRAINT "league_year_finishes_squad_id_fkey";
DROP INDEX "league_year_finishes_squad_id_idx";
CREATE INDEX "contest_squad_finishes_squad_id_league_id_idx" ON "contest_squad_finishes"("squad_id", "league_id");
ALTER TABLE "contest_squad_finishes" ADD CONSTRAINT "contest_squad_finishes_squad_fkey" FOREIGN KEY ("squad_id", "league_id") REFERENCES "squads"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;
