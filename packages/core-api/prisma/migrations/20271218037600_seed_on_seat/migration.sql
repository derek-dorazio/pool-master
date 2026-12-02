-- 10h.2c.5 (#2182): a seated event's playoff seed lives only on its Season seat.

-- A released bracket's seeds are fixed (#698). Once a seated event's rows lose their copies, a
-- team's seed is its seat's, so a released seated event with a seeded active team that no seat of
-- the event holds would lose a locked seed: stop and seat it first (the set-bracket-seeds skill).
-- Real events only: a test event (on test slots, QA only) is test data a reload rebuilds.
DO $$
DECLARE
  unseated_count integer;
BEGIN
  SELECT COUNT(*) INTO unseated_count
  FROM "sport_event_participants" AS field
  JOIN "sport_events" AS event ON event."id" = field."sport_event_id"
  WHERE field."seed_number" IS NOT NULL
    AND field."status" = 'ACTIVE'
    AND event."status" <> 'DRAFT'
    AND EXISTS (
      SELECT 1
      FROM "sport_event_slots" AS event_slot
      JOIN "sport_league_season_competition_slots" AS season_slot
        ON season_slot."id" = event_slot."sport_league_season_competition_slot_id" AND NOT season_slot."is_test_data"
      JOIN "sport_league_season_competition_slot_bracket_seats" AS seat
        ON seat."sport_league_season_competition_slot_id" = season_slot."id"
      WHERE event_slot."sport_event_id" = field."sport_event_id"
    )
    AND NOT EXISTS (
      SELECT 1
      FROM "sport_event_slots" AS event_slot
      JOIN "sport_league_season_competition_slot_bracket_seats" AS seat
        ON seat."sport_league_season_competition_slot_id" = event_slot."sport_league_season_competition_slot_id"
      JOIN "sport_league_season_teams" AS season_team ON season_team."id" = seat."season_team_id"
      WHERE event_slot."sport_event_id" = field."sport_event_id"
        AND season_team."participant_id" = field."participant_id"
    );
  IF unseated_count > 0 THEN
    RAISE EXCEPTION '% seeded team(s) of released seated events hold no seat; seat them before this migration', unseated_count;
  END IF;
END $$;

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

-- One seat per team per Season competition (pre-review edits 1 and 2). The seat copies its Season
-- slot's Season competition and test flag, held to the slot's by the seat's Season slot key, so the
-- pair (Season, competition) goes through the table that holds it.
ALTER TABLE "sport_league_season_competition_slot_bracket_seats"
  ADD COLUMN "sport_league_season_competition_id" UUID,
  ADD COLUMN "is_test_data" BOOLEAN;

UPDATE "sport_league_season_competition_slot_bracket_seats" AS seat
SET "sport_league_season_competition_id" = slot."sport_league_season_competition_id",
    "is_test_data" = slot."is_test_data"
FROM "sport_league_season_competition_slots" AS slot
WHERE slot."id" = seat."sport_league_season_competition_slot_id";

ALTER TABLE "sport_league_season_competition_slot_bracket_seats"
  ALTER COLUMN "sport_league_season_competition_id" SET NOT NULL,
  ALTER COLUMN "is_test_data" SET NOT NULL;

ALTER TABLE "sport_league_season_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey";
DROP INDEX "sport_league_season_slot_bracket_seats_season_slot_idx";
DROP INDEX "sport_league_season_competition_slots_season_definition_id_key";
CREATE UNIQUE INDEX "sport_league_season_competition_slots_seat_target_key" ON "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "id");
CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "sport_league_season_competition_slot_id");
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_id", "is_test_data", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A team holds one real seat per Season competition; a test slot's seats are a test event's own
-- (a root admin's test slot copies the definition's seats in the same Season and competition).
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_competition_team_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_id", "season_team_id") WHERE NOT "is_test_data";
