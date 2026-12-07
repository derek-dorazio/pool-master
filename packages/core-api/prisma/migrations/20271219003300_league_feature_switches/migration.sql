-- #2667: a commissioner can turn the league championship and the league's cups off; both start on.
CREATE TYPE "PrismaLeagueFeatureSwitch" AS ENUM ('ON', 'OFF');

ALTER TABLE "leagues"
  ADD COLUMN "championship_switch" "PrismaLeagueFeatureSwitch" NOT NULL DEFAULT 'ON',
  ADD COLUMN "cups_switch" "PrismaLeagueFeatureSwitch" NOT NULL DEFAULT 'ON',
  ADD COLUMN "setup_guide_championships_chosen_at" TIMESTAMPTZ;
