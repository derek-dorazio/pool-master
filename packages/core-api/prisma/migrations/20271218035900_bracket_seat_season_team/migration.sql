-- League model 10h.2c.3 (#2182, #2053): a Season bracket seat holds one of its Season's teams.
-- The seat takes its Season slot's Season, and its team is a row of the Season's teams
-- (sport_league_season_team_conferences), so a root admin seats the published bracket from the
-- Season's teams before any event exists, and nothing can seat a team outside the Season.

-- The Season slot key the seat's Season-slot foreign key reads through.
CREATE UNIQUE INDEX "sport_league_season_competition_slots_season_definition_id_key" ON "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "id");

-- The seat's Season, from its Season slot.
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD COLUMN "sport_league_season_id" UUID;
UPDATE "sport_league_season_competition_slot_bracket_seats" AS seat
SET "sport_league_season_id" = slot."sport_league_season_id"
FROM "sport_league_season_competition_slots" AS slot
WHERE slot."id" = seat."sport_league_season_competition_slot_id";
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ALTER COLUMN "sport_league_season_id" SET NOT NULL;

-- A seat holding a team that is not one of its Season's teams could not be set under the rule; it
-- is emptied, so its BRACKET_SEATS_EMPTY finding reopens and it is set again from the Season's teams.
UPDATE "sport_league_season_competition_slot_bracket_seats" AS seat
SET "participant_id" = NULL
WHERE seat."participant_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "sport_league_season_team_conferences" AS team
    WHERE team."sport_league_season_id" = seat."sport_league_season_id" AND team."participant_id" = seat."participant_id"
  );

-- The Season slot through the seat's Season.
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey";
DROP INDEX "sport_league_season_slot_bracket_seats_season_slot_idx";
CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id");
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The team through the Season's teams.
CREATE INDEX "sport_league_season_slot_bracket_seats_season_team_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "participant_id");
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_team_fkey" FOREIGN KEY ("sport_league_season_id", "participant_id") REFERENCES "sport_league_season_team_conferences"("sport_league_season_id", "participant_id") ON DELETE RESTRICT ON UPDATE CASCADE;
