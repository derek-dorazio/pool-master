-- League model 10h.2c.3 (#2182, #2053): a Season's teams are one list, and a playoff seat holds
-- one of them.
-- 1. sport_league_season_team_conferences becomes sport_league_season_teams: the league's
--    definitive list of a Season's teams, each with its conference (the league's team sync fills
--    it for the current Season from now on, with no event needed). Its rows and ids are kept.
-- 2. A Season bracket seat takes its Season slot's Season and holds a Season team row by its id
--    (season_team_id) in place of a league team (participant_id). Each seat's team is carried
--    over; a seat whose team is not one of its Season's teams is left empty, so its
--    BRACKET_SEATS_EMPTY finding reopens and it is set again from the Season's teams.

-- 1. The Season's teams.
ALTER TABLE "sport_league_season_team_conferences" RENAME TO "sport_league_season_teams";
ALTER TABLE "sport_league_season_teams" RENAME CONSTRAINT "sport_league_season_team_conferences_pkey" TO "sport_league_season_teams_pkey";
ALTER TABLE "sport_league_season_teams" RENAME CONSTRAINT "sport_league_season_team_conferences_season_fkey" TO "sport_league_season_teams_season_fkey";
ALTER TABLE "sport_league_season_teams" RENAME CONSTRAINT "sport_league_season_team_conferences_team_fkey" TO "sport_league_season_teams_team_fkey";
ALTER TABLE "sport_league_season_teams" RENAME CONSTRAINT "sport_league_season_team_conferences_conference_fkey" TO "sport_league_season_teams_conference_fkey";
ALTER TABLE "sport_league_season_teams" RENAME CONSTRAINT "sport_league_season_team_conferences_division_fkey" TO "sport_league_season_teams_division_fkey";
ALTER INDEX "sport_league_season_team_conferences_season_team_key" RENAME TO "sport_league_season_teams_season_team_key";
ALTER INDEX "sport_league_season_team_conferences_team_idx" RENAME TO "sport_league_season_teams_team_idx";
ALTER INDEX "sport_league_season_team_conferences_division_idx" RENAME TO "sport_league_season_teams_division_idx";
-- A seat's key to its Season team, through the seat's Season.
CREATE UNIQUE INDEX "sport_league_season_teams_season_id_key" ON "sport_league_season_teams"("sport_league_season_id", "id");

-- The Season slot key the seat's Season-slot foreign key reads through.
CREATE UNIQUE INDEX "sport_league_season_competition_slots_season_definition_id_key" ON "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "id");

-- 2. The seat's Season, from its Season slot.
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD COLUMN "sport_league_season_id" UUID;
UPDATE "sport_league_season_competition_slot_bracket_seats" AS seat
SET "sport_league_season_id" = slot."sport_league_season_id"
FROM "sport_league_season_competition_slots" AS slot
WHERE slot."id" = seat."sport_league_season_competition_slot_id";
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ALTER COLUMN "sport_league_season_id" SET NOT NULL;

-- The seat's team as one of its Season's teams.
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD COLUMN "season_team_id" UUID;
UPDATE "sport_league_season_competition_slot_bracket_seats" AS seat
SET "season_team_id" = team."id"
FROM "sport_league_season_teams" AS team
WHERE team."sport_league_season_id" = seat."sport_league_season_id" AND team."participant_id" = seat."participant_id";

ALTER TABLE "sport_league_season_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_team_fkey";
DROP INDEX "sport_league_season_slot_bracket_seats_team_idx";
DROP INDEX "sport_league_season_slot_bracket_seats_team_key";
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" DROP COLUMN "participant_id";
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_team_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "season_team_id");
CREATE INDEX "sport_league_season_slot_bracket_seats_season_team_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "season_team_id");
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_team_fkey" FOREIGN KEY ("sport_league_season_id", "season_team_id") REFERENCES "sport_league_season_teams"("sport_league_season_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The Season slot through the seat's Season.
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey";
DROP INDEX "sport_league_season_slot_bracket_seats_season_slot_idx";
CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id");
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
