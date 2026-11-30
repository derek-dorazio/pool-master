-- #2182 (slice 10h, question 3, Derek 2026-11-30): which of a competition's Season slots share one
-- sport event is a column, not the adapter's grouping. ONE_EVENT for a playoff, the CFP, the bowls,
-- the conference title games and the soccer tournaments (their group matchdays and knockout are one
-- event: contests cover slots, and the sweepstake covers them all). EVENT_PER_SLOT for a regular
-- season or preseason (each week, each tournament its own event) and for a competition made only of
-- tournament slots (the PGA TOUR's and NASCAR's postseason). Every competition gets a value; the
-- column has no default, so a competition added later names its own.

CREATE TYPE "PrismaEventGrouping" AS ENUM ('ONE_EVENT', 'EVENT_PER_SLOT');

ALTER TABLE "sport_league_competitions" ADD COLUMN "event_grouping" "PrismaEventGrouping";

UPDATE "sport_league_competitions" c
SET "event_grouping" = CASE
  WHEN c."league_phase" IN ('PRESEASON', 'REGULAR') THEN 'EVENT_PER_SLOT'::"PrismaEventGrouping"
  WHEN EXISTS (SELECT 1 FROM "sport_league_competition_slots" s WHERE s."sport_league_competition_id" = c."id")
    AND NOT EXISTS (SELECT 1 FROM "sport_league_competition_slots" s WHERE s."sport_league_competition_id" = c."id" AND s."slot_kind" <> 'TOURNAMENT')
    AND (SELECT count(*) FROM "sport_league_competition_slots" s WHERE s."sport_league_competition_id" = c."id") > 1
    THEN 'EVENT_PER_SLOT'::"PrismaEventGrouping"
  ELSE 'ONE_EVENT'::"PrismaEventGrouping"
END;

ALTER TABLE "sport_league_competitions" ALTER COLUMN "event_grouping" SET NOT NULL;
