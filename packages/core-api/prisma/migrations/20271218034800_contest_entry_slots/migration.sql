-- Slice 17 part B1 (#2016): an entry's status, submit and tiebreaker guess move from its row per
-- event (contest_entry_events) to its row per covered slot (contest_entry_slots). Pick'em and
-- survivor get a row per covered slot; every other contest type one row, for its first covered
-- slot in play order (event start, then slot start, then the Season slot's id: the order the API
-- reads them in).
-- The entry's own tiebreaker (contest_entries.tiebreaker_value, a roster contest's) moves onto
-- that one row.

-- Composite key, so an entry slot's covered slot is one of its own contest's.
CREATE UNIQUE INDEX "contest_season_slots_contest_id_id_key" ON "contest_season_slots"("contest_id", "id");

CREATE TABLE "contest_entry_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_entry_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "status" "PrismaContestEntryStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMPTZ,
    "tiebreaker_value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slots_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "contest_entry_slots_contest_season_slot_id_idx" ON "contest_entry_slots"("contest_season_slot_id");

-- A contest's rows, read when its covered slots change.
CREATE INDEX "contest_entry_slots_contest_id_contest_season_slot_id_idx" ON "contest_entry_slots"("contest_id", "contest_season_slot_id");
CREATE UNIQUE INDEX "contest_entry_slots_contest_entry_id_contest_season_slot_id_key" ON "contest_entry_slots"("contest_entry_id", "contest_season_slot_id");

ALTER TABLE "contest_entry_slots" ADD CONSTRAINT "contest_entry_slots_entry_fkey" FOREIGN KEY ("contest_entry_id", "contest_id") REFERENCES "contest_entries"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contest_entry_slots" ADD CONSTRAINT "contest_entry_slots_contest_season_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each contest's covered slots with their event and play order.
CREATE TEMPORARY TABLE "covered_slot_order" AS
SELECT css."id" AS "contest_season_slot_id",
       css."contest_id",
       ses."sport_event_id",
       ROW_NUMBER() OVER (
         PARTITION BY css."contest_id"
         ORDER BY se."start_date" ASC NULLS LAST, slot."starts_at" ASC NULLS LAST, css."sport_league_season_competition_slot_id" ASC
       ) AS "play_order",
       ROW_NUMBER() OVER (
         PARTITION BY css."contest_id", ses."sport_event_id"
         ORDER BY slot."starts_at" ASC NULLS LAST, css."sport_league_season_competition_slot_id" ASC
       ) AS "in_event_order"
FROM "contest_season_slots" css
JOIN "sport_league_season_competition_slots" slot ON slot."id" = css."sport_league_season_competition_slot_id"
LEFT JOIN "sport_event_slots" ses ON ses."sport_league_season_competition_slot_id" = css."sport_league_season_competition_slot_id"
LEFT JOIN "sport_events" se ON se."id" = ses."sport_event_id";

-- Pick'em and survivor: a row per entry and covered slot, with the entry's status in the slot's
-- event. The event's tiebreaker guess goes on the event's first covered slot, the row the API
-- reads and writes an event's guess on until pick windows make each slot its own week.
INSERT INTO "contest_entry_slots" ("contest_entry_id", "contest_id", "contest_season_slot_id", "status", "submitted_at", "tiebreaker_value", "updated_at")
SELECT ce."id", ce."contest_id", cso."contest_season_slot_id",
       COALESCE(cee."status", 'DRAFT'), cee."submitted_at",
       CASE WHEN cso."in_event_order" = 1 THEN cee."tiebreaker_value" END,
       CURRENT_TIMESTAMP
FROM "contest_entries" ce
JOIN "contests" c ON c."id" = ce."contest_id"
JOIN "covered_slot_order" cso ON cso."contest_id" = ce."contest_id"
LEFT JOIN "contest_entry_events" cee ON cee."contest_entry_id" = ce."id" AND cee."sport_event_id" = cso."sport_event_id"
WHERE c."selection_type" IN ('PICK_EM', 'SURVIVOR');

-- Every other type: one row per entry, for the first covered slot. It keeps the entry's state
-- across its events: SUBMITTED if it submitted any of them, at its earliest submit, and its
-- tiebreaker (the first covered event's guess, else its earliest event's, else the entry's own).
INSERT INTO "contest_entry_slots" ("contest_entry_id", "contest_id", "contest_season_slot_id", "status", "submitted_at", "tiebreaker_value", "updated_at")
SELECT ce."id", ce."contest_id", cso."contest_season_slot_id",
       CASE WHEN EXISTS (
         SELECT 1 FROM "contest_entry_events" s WHERE s."contest_entry_id" = ce."id" AND s."status" = 'SUBMITTED'
       ) THEN 'SUBMITTED'::"PrismaContestEntryStatus" ELSE 'DRAFT'::"PrismaContestEntryStatus" END,
       (SELECT MIN(s."submitted_at") FROM "contest_entry_events" s WHERE s."contest_entry_id" = ce."id" AND s."status" = 'SUBMITTED'),
       COALESCE(
         cee."tiebreaker_value",
         (SELECT o."tiebreaker_value" FROM "contest_entry_events" o
           JOIN "sport_events" oe ON oe."id" = o."sport_event_id"
           WHERE o."contest_entry_id" = ce."id" AND o."tiebreaker_value" IS NOT NULL
           ORDER BY oe."start_date" ASC NULLS LAST, o."sport_event_id" LIMIT 1),
         ce."tiebreaker_value"
       ),
       CURRENT_TIMESTAMP
FROM "contest_entries" ce
JOIN "contests" c ON c."id" = ce."contest_id"
JOIN "covered_slot_order" cso ON cso."contest_id" = ce."contest_id" AND cso."play_order" = 1
LEFT JOIN "contest_entry_events" cee ON cee."contest_entry_id" = ce."id" AND cee."sport_event_id" = cso."sport_event_id"
WHERE c."selection_type" NOT IN ('PICK_EM', 'SURVIVOR');

-- Nothing is dropped without a home, unless dropping it is intended (#2016):
--   * a pick'em or survivor event row with state (submitted, or a guess) whose event no covered
--     slot of its contest sits in, and
--   * any entry state (a submitted event row, a guess, or the entry's own tiebreaker) of a
--     contest covering no slot
--     have no home, so the migration stops. An empty DRAFT row outside coverage holds nothing.
--   * A roster entry's other events' rows are folded into its one row above: counted and logged.
DO $$
DECLARE
  homeless_weeks INTEGER;
  homeless_entries INTEGER;
  folded INTEGER;
BEGIN
  SELECT COUNT(*) INTO homeless_weeks
  FROM "contest_entry_events" cee
  JOIN "contest_entries" ce ON ce."id" = cee."contest_entry_id"
  JOIN "contests" c ON c."id" = ce."contest_id"
  WHERE c."selection_type" IN ('PICK_EM', 'SURVIVOR')
    AND (cee."status" = 'SUBMITTED' OR cee."tiebreaker_value" IS NOT NULL)
    AND NOT EXISTS (
      SELECT 1 FROM "covered_slot_order" cso
      WHERE cso."contest_id" = ce."contest_id" AND cso."sport_event_id" = cee."sport_event_id"
    );
  SELECT COUNT(*) INTO homeless_entries
  FROM "contest_entries" ce
  WHERE NOT EXISTS (SELECT 1 FROM "contest_entry_slots" ces WHERE ces."contest_entry_id" = ce."id")
    AND (ce."tiebreaker_value" IS NOT NULL
      OR EXISTS (SELECT 1 FROM "contest_entry_events" cee WHERE cee."contest_entry_id" = ce."id"
        AND (cee."status" = 'SUBMITTED' OR cee."tiebreaker_value" IS NOT NULL)));
  IF homeless_weeks > 0 OR homeless_entries > 0 THEN
    RAISE EXCEPTION 'contest_entry_slots: % pick''em or survivor event rows outside their contest''s coverage, and % entries with state in a contest covering no slot, would be dropped', homeless_weeks, homeless_entries;
  END IF;
  SELECT COUNT(*) INTO folded
  FROM "contest_entry_events" cee
  JOIN "contest_entries" ce ON ce."id" = cee."contest_entry_id"
  JOIN "contests" c ON c."id" = ce."contest_id"
  WHERE c."selection_type" NOT IN ('PICK_EM', 'SURVIVOR')
    AND NOT EXISTS (
      SELECT 1 FROM "covered_slot_order" cso
      WHERE cso."contest_id" = ce."contest_id" AND cso."play_order" = 1 AND cso."sport_event_id" = cee."sport_event_id"
    );
  RAISE NOTICE 'contest_entry_slots: % event rows of roster, bracket and squares entries folded into their entry''s one row', folded;
END $$;

DROP TABLE "covered_slot_order";

DROP TABLE "contest_entry_events";
ALTER TABLE "contest_entries" DROP COLUMN "tiebreaker_value";
