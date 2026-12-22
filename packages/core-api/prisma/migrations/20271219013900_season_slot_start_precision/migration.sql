-- How precise a Season slot's start is (#3097): a day only, or a time of day, copied with the start
-- from its earliest Game's kickoff or the feed's games for it. A day-only start is a missing time.
ALTER TABLE "sport_league_season_competition_slots" ADD COLUMN "starts_at_precision" "PrismaStartPrecision";

-- Only so the check below can be added over slots dated before the column.
UPDATE "sport_league_season_competition_slots" SET "starts_at_precision" = 'DATE_TIME' WHERE "starts_at" IS NOT NULL;

-- The precision is set exactly when the start is.
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_starts_at_precision_check"
  CHECK (("starts_at" IS NULL) = ("starts_at_precision" IS NULL));

-- The day-only slots near a time (`dayOnlySlotsDueInBand`), which every "is it due" read takes first.
CREATE INDEX "sport_league_season_competition_slots_precision_starts_at_idx" ON "sport_league_season_competition_slots"("starts_at_precision", "starts_at");
