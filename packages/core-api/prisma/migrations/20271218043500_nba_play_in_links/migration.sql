-- 10h.2h (#2369): where a play-in match's winner or loser goes, timeless, for a league whose
-- play-in has the same shape every year; each Season slot made from the definition copies its
-- links (definition_link_id). The NBA's play-in, per conference: game A (7 v 8), whose winner fills
-- the first-round 7 seat and whose loser plays game C; game B (9 v 10), whose winner plays game C;
-- game C, whose winner fills the first-round 8 seat. A league, competition or slot missing from
-- this database is skipped.

-- CreateTable
CREATE TABLE "sport_league_competition_play_in_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_competition_id" UUID NOT NULL,
    "slot_id" UUID NOT NULL,
    "match_number" INTEGER NOT NULL,
    "outcome" "PrismaPlayInOutcome" NOT NULL,
    "to_definition_seat_id" UUID,
    "to_match_number" INTEGER,
    "to_side_number" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_play_in_links_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "sport_league_season_competition_play_in_links" ADD COLUMN "definition_link_id" UUID;

-- CreateIndex
CREATE INDEX "sport_league_competition_play_in_links_slot_idx" ON "sport_league_competition_play_in_links"("sport_league_competition_id", "slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_play_in_links_source_key" ON "sport_league_competition_play_in_links"("slot_id", "match_number", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_play_in_links_side_key" ON "sport_league_competition_play_in_links"("slot_id", "to_match_number", "to_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_play_in_links_seat_key" ON "sport_league_competition_play_in_links"("sport_league_competition_id", "to_definition_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_competition_id_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_play_in_links_definition_link_idx" ON "sport_league_season_competition_play_in_links"("definition_link_id");

-- AddForeignKey
ALTER TABLE "sport_league_competition_play_in_links" ADD CONSTRAINT "sport_league_competition_play_in_links_slot_fkey" FOREIGN KEY ("sport_league_competition_id", "slot_id") REFERENCES "sport_league_competition_slots"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_play_in_links" ADD CONSTRAINT "sport_league_competition_play_in_links_to_seat_fkey" FOREIGN KEY ("sport_league_competition_id", "to_definition_seat_id") REFERENCES "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_definition_link_fkey" FOREIGN KEY ("definition_link_id") REFERENCES "sport_league_competition_play_in_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A link has exactly one target, a seat or a match side; a LOSER link never fills a seat; numbers count from 1.
ALTER TABLE "sport_league_competition_play_in_links" ADD CONSTRAINT "sport_league_competition_play_in_links_target_check" CHECK (
  ("to_match_number" IS NULL) = ("to_side_number" IS NULL)
  AND num_nonnulls("to_definition_seat_id", "to_match_number") = 1
  AND ("outcome" = 'WINNER' OR "to_definition_seat_id" IS NULL)
  AND "match_number" >= 1
  AND ("to_match_number" IS NULL OR "to_match_number" >= 1)
  AND ("to_side_number" IS NULL OR "to_side_number" IN (1, 2))
);

-- The NBA's play-in seats, per conference in bracket order (East A=1, B=2, C=3; West A=4, B=5,
-- C=6): game A seeds 7 and 8, game B seeds 9 and 10, the better seed on side 1. Game C has no seats:
-- both its sides are fed by links.
CREATE TEMPORARY TABLE "play_in_seats" ("sport_league_id" UUID, "group_code" TEXT, "seed" INT, "match_number" INT, "side_number" INT) ON COMMIT DROP;
INSERT INTO "play_in_seats" VALUES
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 7, 1, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 8, 1, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 9, 2, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 10, 2, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 7, 4, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 8, 4, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 9, 5, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 10, 5, 2);

INSERT INTO "sport_league_competition_slot_bracket_seats" ("sport_league_competition_id", "sport_league_competition_slot_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT c."id", s."id", g."id", x."seed", x."match_number", x."side_number", CURRENT_TIMESTAMP
FROM "play_in_seats" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = x."sport_league_id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = 'PLAY_IN'
JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = c."id" AND g."code" = x."group_code"
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_competition_slot_bracket_seats" have WHERE have."sport_league_competition_slot_id" = s."id");

-- The NBA's play-in links, per conference: A's winner to the first-round 7 seat, A's loser to C side
-- 1, B's winner to C side 2, C's winner to the first-round 8 seat.
CREATE TEMPORARY TABLE "play_in_links" ("sport_league_id" UUID, "group_code" TEXT, "match_number" INT, "outcome" TEXT, "to_seed" INT, "to_match_number" INT, "to_side_number" INT) ON COMMIT DROP;
INSERT INTO "play_in_links" VALUES
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 1, 'WINNER', 7, NULL, NULL), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 1, 'LOSER', NULL, 3, 1),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 2, 'WINNER', NULL, 3, 2), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'EAST', 3, 'WINNER', 8, NULL, NULL),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 4, 'WINNER', 7, NULL, NULL), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 4, 'LOSER', NULL, 6, 1),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 5, 'WINNER', NULL, 6, 2), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'WEST', 6, 'WINNER', 8, NULL, NULL);

INSERT INTO "sport_league_competition_play_in_links" ("sport_league_competition_id", "slot_id", "match_number", "outcome", "to_definition_seat_id", "to_match_number", "to_side_number", "updated_at")
SELECT c."id", s."id", x."match_number", x."outcome"::"PrismaPlayInOutcome", seat."id", x."to_match_number", x."to_side_number", CURRENT_TIMESTAMP
FROM "play_in_links" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = x."sport_league_id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = 'PLAY_IN'
JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = c."id" AND g."code" = x."group_code"
LEFT JOIN "sport_league_competition_slots" r ON r."sport_league_competition_id" = c."id" AND r."key" = 'ROUND_OF_16'
LEFT JOIN "sport_league_competition_slot_bracket_seats" seat ON seat."sport_league_competition_slot_id" = r."id" AND seat."seed_group_id" = g."id" AND seat."seed" = x."to_seed"
WHERE (x."to_seed" IS NULL OR seat."id" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "sport_league_competition_play_in_links" have WHERE have."slot_id" = s."id");

-- A Season whose first-round seat a play-in winner fills already holds a team (seated by hand,
-- before this migration) is left as it is, and listed: a root admin corrects it through the seats
-- and play-in links routes. Nothing here guesses its values.
DO $$
DECLARE kept RECORD;
BEGIN
  FOR kept IN
    SELECT DISTINCT seat."sport_league_season_id"
    FROM "sport_league_competition_play_in_links" link
    JOIN "sport_league_season_competition_slot_bracket_seats" seat ON seat."definition_seat_id" = link."to_definition_seat_id"
    WHERE seat."season_team_id" IS NOT NULL
  LOOP
    RAISE NOTICE 'Season % already seats a team where a play-in winner goes: its play-in seats and links are not copied', kept."sport_league_season_id";
  END LOOP;
END $$;

CREATE TEMPORARY TABLE "seated_by_hand" ON COMMIT DROP AS
SELECT DISTINCT seat."sport_league_season_id"
FROM "sport_league_competition_play_in_links" link
JOIN "sport_league_season_competition_slot_bracket_seats" seat ON seat."definition_seat_id" = link."to_definition_seat_id"
WHERE seat."season_team_id" IS NOT NULL;

-- Every other existing Season slot of a play-in definition with links takes a copy of its seats, no team yet...
INSERT INTO "sport_league_season_competition_slot_bracket_seats" ("sport_league_id", "sport_league_competition_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id", "sport_league_season_id", "sport_league_season_competition_id", "is_test_data", "definition_seat_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT ss."sport_league_id", seat."sport_league_competition_id", seat."sport_league_competition_slot_id", ss."id", ss."sport_league_season_id", ss."sport_league_season_competition_id", ss."is_test_data", seat."id", seat."seed_group_id", seat."seed", seat."match_number", seat."starting_side_number", CURRENT_TIMESTAMP
FROM "sport_league_competition_slot_bracket_seats" seat
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = seat."sport_league_competition_slot_id"
WHERE EXISTS (SELECT 1 FROM "sport_league_competition_play_in_links" link WHERE link."slot_id" = seat."sport_league_competition_slot_id")
  AND ss."sport_league_season_id" NOT IN (SELECT "sport_league_season_id" FROM "seated_by_hand")
  AND NOT EXISTS (SELECT 1 FROM "sport_league_season_competition_slot_bracket_seats" have WHERE have."definition_seat_id" = seat."id" AND have."sport_league_season_competition_slot_id" = ss."id");

-- ...and of its links, a seat target mapped to that Season competition's copy of the seat.
INSERT INTO "sport_league_season_competition_play_in_links" ("sport_league_season_competition_id", "season_slot_id", "match_number", "outcome", "to_season_seat_id", "to_match_number", "to_side_number", "definition_link_id", "updated_at")
SELECT ss."sport_league_season_competition_id", ss."id", link."match_number", link."outcome", season_seat."id", link."to_match_number", link."to_side_number", link."id", CURRENT_TIMESTAMP
FROM "sport_league_competition_play_in_links" link
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = link."slot_id"
LEFT JOIN "sport_league_season_competition_slot_bracket_seats" season_seat ON season_seat."definition_seat_id" = link."to_definition_seat_id"
  AND season_seat."sport_league_season_competition_id" = ss."sport_league_season_competition_id"
  AND season_seat."is_test_data" = ss."is_test_data"
WHERE ss."sport_league_season_id" NOT IN (SELECT "sport_league_season_id" FROM "seated_by_hand")
  AND (link."to_definition_seat_id" IS NULL OR season_seat."id" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "sport_league_season_competition_play_in_links" have WHERE have."season_slot_id" = ss."id" AND have."match_number" = link."match_number" AND have."outcome" = link."outcome");

-- The NBA's play-in games are read again (#2369): the feed sends them under their own season
-- type, which the adapter codes PLAYIN, and they are placed in the PLAY_IN slot by that code.
INSERT INTO "sport_league_competition_slot_provider_mappings" ("sport_league_id", "sport_league_competition_slot_id", "sport_league_provider_mapping_id", "match_type", "provider_value", "updated_at")
SELECT slot."sport_league_id", slot."id", round_of_16."sport_league_provider_mapping_id", 'PROVIDER_CODE', 'PLAYIN', CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" slot
JOIN "sport_league_competition_slots" r16 ON r16."sport_league_competition_id" = slot."sport_league_competition_id" AND r16."key" = 'ROUND_OF_16'
JOIN "sport_league_competition_slot_provider_mappings" round_of_16 ON round_of_16."sport_league_competition_slot_id" = r16."id" AND round_of_16."match_type" = 'PROVIDER_CODE'
WHERE slot."sport_league_id" = '09f45f12-11be-43ac-bfa6-70a53f6e0169' AND slot."key" = 'PLAY_IN'
ON CONFLICT DO NOTHING;
