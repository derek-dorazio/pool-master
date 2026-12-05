-- #2314: a week event stores no name. Its shown name is worked out when read, from its league's
-- name and its slot's week number, so the English names the sync stored ("NFL Week 5", "Premier
-- League Matchweek 11") go. A synced event is a week event by its slot link: a real (not test)
-- Season slot of a nameless WEEK slot definition in an EVENT_PER_SLOT competition (a week slot with
-- a proper name keeps it). The event's name text is never read.
ALTER TABLE "sport_events" ALTER COLUMN "name" DROP NOT NULL;

UPDATE "sport_events" AS e
SET "name" = NULL
WHERE EXISTS (
  SELECT 1
  FROM "sport_event_slots" AS es
  JOIN "sport_league_season_competition_slots" AS ss ON ss."id" = es."sport_league_season_competition_slot_id"
  JOIN "sport_league_competition_slots" AS d ON d."id" = ss."sport_league_competition_slot_id"
  JOIN "sport_league_competitions" AS c ON c."id" = d."sport_league_competition_id"
  WHERE es."sport_event_id" = e."id"
    AND ss."is_test_data" = false
    AND d."slot_kind" = 'WEEK'
    AND d."name" IS NULL
    AND c."event_grouping" = 'EVENT_PER_SLOT'
);

-- An event search finds a week event by its slot definition's week number (#2314).
CREATE INDEX "sport_league_competition_slots_week_number_idx" ON "sport_league_competition_slots"("week_number");
