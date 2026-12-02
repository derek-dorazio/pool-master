-- League model 10h.2d (#2182): where a competition's field comes from. FEED: the feed's teams are
-- the field. SEATS: the teams a root admin seats on its Season seats are, so a seat write adds or
-- removes the seated team's field row. The College Football Playoff is the one SEATS competition
-- today (its feed marks no playoff game); every other competition is FEED. No default: each
-- competition is set here, and every new one names its source.

CREATE TYPE "PrismaCompetitionFieldSource" AS ENUM ('FEED', 'SEATS');

ALTER TABLE "sport_league_competitions" ADD COLUMN "field_source" "PrismaCompetitionFieldSource";

UPDATE "sport_league_competitions"
SET "field_source" = CASE
  WHEN "sport_league_id" = '37b259d2-b681-4ca5-94d4-894d5e9bcc10' AND "code" = 'CFP' THEN 'SEATS'::"PrismaCompetitionFieldSource"
  ELSE 'FEED'::"PrismaCompetitionFieldSource"
END;

ALTER TABLE "sport_league_competitions" ALTER COLUMN "field_source" SET NOT NULL;
