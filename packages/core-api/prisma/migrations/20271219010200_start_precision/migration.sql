-- How precise a fed start is (#3068): a day only, or a time of day.
CREATE TYPE "PrismaStartPrecision" AS ENUM ('DATE', 'DATE_TIME');

ALTER TABLE "sport_event_round_matches" ADD COLUMN "scheduled_date_precision" "PrismaStartPrecision";
ALTER TABLE "sport_event_round_match_games" ADD COLUMN "scheduled_date_precision" "PrismaStartPrecision";

-- A stored start predates the column; the feed's next schedule sync writes its real precision.
UPDATE "sport_event_round_matches" SET "scheduled_date_precision" = 'DATE_TIME' WHERE "scheduled_date" IS NOT NULL;
UPDATE "sport_event_round_match_games" SET "scheduled_date_precision" = 'DATE_TIME' WHERE "scheduled_date" IS NOT NULL;

-- The precision is set exactly when the start is.
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_scheduled_date_precision_check"
  CHECK (("scheduled_date" IS NULL) = ("scheduled_date_precision" IS NULL));
ALTER TABLE "sport_event_round_match_games" ADD CONSTRAINT "sport_event_round_match_games_scheduled_date_precision_check"
  CHECK (("scheduled_date" IS NULL) = ("scheduled_date_precision" IS NULL));

ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'GAME_NOT_STARTED_AT_KICKOFF';
