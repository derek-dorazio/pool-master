-- 10h.2c.5 (#2182): a seated event's playoff seed lives only on its Season seat.

-- A seated event's field rows read their seeds from their seats, so the copies the seat write and
-- the field sync left on them go: an event is seated when one of its slots has Season seats.
UPDATE "sport_event_participants" AS field
SET "seed_number" = NULL
WHERE field."seed_number" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM "sport_event_slots" AS event_slot
    JOIN "sport_league_season_competition_slot_bracket_seats" AS seat
      ON seat."sport_league_season_competition_slot_id" = event_slot."sport_league_season_competition_slot_id"
    WHERE event_slot."sport_event_id" = field."sport_event_id"
  );

-- One seat per team per Season competition: a team's seed in a postseason is one row.
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_competition_team_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "sport_league_competition_id", "season_team_id");
