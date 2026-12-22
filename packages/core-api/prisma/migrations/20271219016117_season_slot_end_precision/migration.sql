-- How precise a Season slot's end is (#3570): a day only, or a time of day, written with the end
-- from its latest Game's kickoff or the feed's end for it. A day-only end is read as the end of
-- that day in the sport league's time zone, never as 00:00 UTC.
ALTER TABLE "sport_league_season_competition_slots" ADD COLUMN "ends_at_precision" "PrismaStartPrecision";

-- Only so the check below can be added over slots dated before the column.
UPDATE "sport_league_season_competition_slots" SET "ends_at_precision" = 'DATE_TIME' WHERE "ends_at" IS NOT NULL;

-- The precision is set exactly when the end is.
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_ends_at_precision_check"
  CHECK (("ends_at" IS NULL) = ("ends_at_precision" IS NULL));
