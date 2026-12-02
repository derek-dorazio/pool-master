-- 21e (#2337): a Season roster row names its team as that Season's team row, not the league-wide
-- participant, so the team is always one of the roster row's own Season's teams.

ALTER TABLE "sport_league_season_participant_teams" ADD COLUMN "season_team_id" UUID;

UPDATE "sport_league_season_participant_teams" AS roster
SET "season_team_id" = season_team."id"
FROM "sport_league_season_teams" AS season_team
WHERE season_team."sport_league_season_id" = roster."sport_league_season_id"
  AND season_team."participant_id" = roster."team_participant_id";

-- A roster row whose team has no row in its Season's team list cannot be moved: stop, drop nothing.
-- The Season's team sync (or the root admin Season team PUT) writes the team's row first.
DO $$
DECLARE
  unmatched_count integer;
BEGIN
  SELECT COUNT(*) INTO unmatched_count FROM "sport_league_season_participant_teams" WHERE "season_team_id" IS NULL;
  IF unmatched_count > 0 THEN
    RAISE EXCEPTION '% roster rows name a team with no row in their Season''s team list; sync the Season''s teams first (#2337)', unmatched_count;
  END IF;
END $$;

ALTER TABLE "sport_league_season_participant_teams" ALTER COLUMN "season_team_id" SET NOT NULL;

ALTER TABLE "sport_league_season_participant_teams" DROP CONSTRAINT "sport_league_season_participant_teams_team_fkey";
DROP INDEX "sport_league_season_participant_teams_team_idx";
ALTER TABLE "sport_league_season_participant_teams" DROP COLUMN "team_participant_id";

CREATE INDEX "sport_league_season_participant_teams_season_team_idx" ON "sport_league_season_participant_teams"("sport_league_season_id", "season_team_id");
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_season_team_fkey" FOREIGN KEY ("sport_league_season_id", "season_team_id") REFERENCES "sport_league_season_teams"("sport_league_season_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
