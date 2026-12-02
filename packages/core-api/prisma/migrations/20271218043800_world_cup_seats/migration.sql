-- 10h.3a (#2182): the FIFA World Cup takes its bracket from its seats, as every seated postseason
-- does, and its group winners and runners-up from the feed's group standings.
--
-- 1. A seat with a seed may have no group, which the Season sets with its team (a third-placed
--    team's seat). A seat with no seed still has no group (a PLAY_IN seat).
ALTER TABLE "sport_league_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_line_check";
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_line_check" CHECK ("seed" IS NOT NULL OR "seed_group_id" IS NULL);
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_seed_line_check";
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_seed_line_check" CHECK ("seed" IS NOT NULL OR "seed_group_id" IS NULL);

-- 2. A provider's value for a seed group: the feed's "A" is GROUP_A, by row. A seed in a value with
--    no row seats nothing and raises SEED_GROUP_UNMAPPED.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SEED_GROUP_UNMAPPED';

CREATE TABLE "sport_league_competition_seed_group_provider_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "provider_value" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_seed_group_provider_mappings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "seed_group_provider_mappings_value_key" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_provider_mapping_id", "provider_value");
CREATE UNIQUE INDEX "seed_group_provider_mappings_group_key" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_provider_mapping_id", "seed_group_id");
CREATE INDEX "seed_group_provider_mappings_seed_group_idx" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_competition_id", "seed_group_id");
CREATE INDEX "seed_group_provider_mappings_competition_idx" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_id", "sport_league_competition_id");
CREATE INDEX "seed_group_provider_mappings_provider_mapping_idx" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

ALTER TABLE "sport_league_competition_seed_group_provider_mappings" ADD CONSTRAINT "seed_group_provider_mappings_competition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sport_league_competition_seed_group_provider_mappings" ADD CONSTRAINT "seed_group_provider_mappings_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sport_league_competition_seed_group_provider_mappings" ADD CONSTRAINT "seed_group_provider_mappings_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. The World Cup's twelve groups, A to L, in its POSTSEASON competition. Their names hold every
--    Season. The league is found by its id (FIFA World Cup), the competition by code.
INSERT INTO "sport_league_competition_seed_groups" ("sport_league_id", "sport_league_competition_id", "code", "name", "description", "order_index", "conference_id", "named_per_season", "updated_at")
SELECT c."sport_league_id", c."id", 'GROUP_' || g."letter", 'Group ' || g."letter",
  'A World Cup group of four. Its winner and runner-up reach the round of 32, as may its third-placed team.',
  g."order_index", NULL, false, CURRENT_TIMESTAMP
FROM "sport_league_competitions" c
CROSS JOIN (VALUES ('A', 1), ('B', 2), ('C', 3), ('D', 4), ('E', 5), ('F', 6), ('G', 7), ('H', 8), ('I', 9), ('J', 10), ('K', 11), ('L', 12)) AS g("letter", "order_index")
WHERE c."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND c."code" = 'POSTSEASON';

-- The feed's value for each group (BALLDONTLIE's `group.name`), on the league's BALLDONTLIE
-- mapping (provider league `worldcup`).
INSERT INTO "sport_league_competition_seed_group_provider_mappings" ("sport_league_id", "sport_league_competition_id", "seed_group_id", "sport_league_provider_mapping_id", "provider_value", "updated_at")
SELECT g."sport_league_id", g."sport_league_competition_id", g."id", m."id", v."provider_value", CURRENT_TIMESTAMP
FROM (VALUES ('GROUP_A', 'A'), ('GROUP_B', 'B'), ('GROUP_C', 'C'), ('GROUP_D', 'D'), ('GROUP_E', 'E'), ('GROUP_F', 'F'),
             ('GROUP_G', 'G'), ('GROUP_H', 'H'), ('GROUP_I', 'I'), ('GROUP_J', 'J'), ('GROUP_K', 'K'), ('GROUP_L', 'L')) AS v("code", "provider_value")
JOIN "sport_league_competition_seed_groups" g ON g."code" = v."code" AND g."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8'
JOIN "sport_league_provider_mappings" m ON m."sport_league_id" = g."sport_league_id"
JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';

-- BALLDONTLIE's World Cup group standings send each team's place in its group.
UPDATE "provider_leagues"
SET "playoff_seeds" = 'SENT', "updated_at" = CURRENT_TIMESTAMP
WHERE "provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11' AND "code" = 'worldcup';

-- 4. The round of 32's seats, from FIFA's 2026 match schedule (FIFA World Cup 26 match schedule,
--    matches 73 to 88; round of 16 matches 89 to 96 pair 74-77, 73-75, 76-78, 79-80, 83-84, 81-82,
--    86-88, 85-87; quarter-finals 97 to 100 pair 89-90, 93-94, 91-92, 95-96; semi-finals 101 and 102
--    pair 97-98 and 99-100). The matches are numbered in our bracket order, not FIFA's, so the
--    generic rule (2n-1 and 2n feed n) gives FIFA's later pairings:
--      ours 1 to 16 = FIFA 74, 77, 73, 75, 83, 84, 81, 82, 76, 78, 79, 80, 86, 88, 85, 87.
--    A group winner holds seed 1 of its group, a runner-up seed 2. The eight best third-placed
--    teams hold seed 3 with no group: which group's third fills each depends on which thirds
--    qualify, so the Season seat's group is set with its team from FIFA's published bracket.
--    The group winner, or the better-placed team, is on side 1.
CREATE TEMPORARY TABLE "world_cup_seats" ("group_code" TEXT, "seed" INT, "match_number" INT, "side_number" INT) ON COMMIT DROP;
INSERT INTO "world_cup_seats" VALUES
  ('GROUP_E', 1, 1, 1), (NULL, 3, 1, 2),          -- FIFA 74: 1E v 3rd A/B/C/D/F
  ('GROUP_I', 1, 2, 1), (NULL, 3, 2, 2),          -- FIFA 77: 1I v 3rd C/D/F/G/H
  ('GROUP_A', 2, 3, 1), ('GROUP_B', 2, 3, 2),     -- FIFA 73: 2A v 2B
  ('GROUP_F', 1, 4, 1), ('GROUP_C', 2, 4, 2),     -- FIFA 75: 1F v 2C
  ('GROUP_K', 2, 5, 1), ('GROUP_L', 2, 5, 2),     -- FIFA 83: 2K v 2L
  ('GROUP_H', 1, 6, 1), ('GROUP_J', 2, 6, 2),     -- FIFA 84: 1H v 2J
  ('GROUP_D', 1, 7, 1), (NULL, 3, 7, 2),          -- FIFA 81: 1D v 3rd B/E/F/I/J
  ('GROUP_G', 1, 8, 1), (NULL, 3, 8, 2),          -- FIFA 82: 1G v 3rd A/E/H/I/J
  ('GROUP_C', 1, 9, 1), ('GROUP_F', 2, 9, 2),     -- FIFA 76: 1C v 2F
  ('GROUP_E', 2, 10, 1), ('GROUP_I', 2, 10, 2),   -- FIFA 78: 2E v 2I
  ('GROUP_A', 1, 11, 1), (NULL, 3, 11, 2),        -- FIFA 79: 1A v 3rd C/E/F/H/I
  ('GROUP_L', 1, 12, 1), (NULL, 3, 12, 2),        -- FIFA 80: 1L v 3rd E/H/I/J/K
  ('GROUP_J', 1, 13, 1), ('GROUP_H', 2, 13, 2),   -- FIFA 86: 1J v 2H
  ('GROUP_D', 2, 14, 1), ('GROUP_G', 2, 14, 2),   -- FIFA 88: 2D v 2G
  ('GROUP_B', 1, 15, 1), (NULL, 3, 15, 2),        -- FIFA 85: 1B v 3rd E/F/G/I/J
  ('GROUP_K', 1, 16, 1), (NULL, 3, 16, 2);        -- FIFA 87: 1K v 3rd D/E/I/J/L

INSERT INTO "sport_league_competition_slot_bracket_seats" ("sport_league_competition_id", "sport_league_competition_slot_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT c."id", s."id", g."id", x."seed", x."match_number", x."side_number", CURRENT_TIMESTAMP
FROM "world_cup_seats" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = 'ROUND_OF_32'
LEFT JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = c."id" AND g."code" = x."group_code";

-- Every existing Season slot of the round of 32 takes a copy of its seats, no team yet (a third's
-- seat no group yet): "Load seeds from provider" seats the winners and runners-up once the group
-- stage is over, and a root admin seats the thirds with the set-bracket-seeds skill.
INSERT INTO "sport_league_season_competition_slot_bracket_seats" ("sport_league_id", "sport_league_competition_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id", "sport_league_season_id", "sport_league_season_competition_id", "is_test_data", "definition_seat_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT ss."sport_league_id", seat."sport_league_competition_id", seat."sport_league_competition_slot_id", ss."id", ss."sport_league_season_id", ss."sport_league_season_competition_id", ss."is_test_data", seat."id", seat."seed_group_id", seat."seed", seat."match_number", seat."starting_side_number", CURRENT_TIMESTAMP
FROM "sport_league_competition_slot_bracket_seats" seat
JOIN "sport_league_competition_slots" s ON s."id" = seat."sport_league_competition_slot_id" AND s."key" = 'ROUND_OF_32' AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8'
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = seat."sport_league_competition_slot_id"
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_season_competition_slot_bracket_seats" have WHERE have."definition_seat_id" = seat."id" AND have."sport_league_season_competition_slot_id" = ss."id");

-- 5. A knockout match's code is its stage's place in the vendor's order of the edition's stages
--    ("Stage sequence order"), and that order counts the group stage first: the round of 32 is
--    stage 2, the final stage 7. The knockout slots' BALLDONTLIE codes (provider league `worldcup`)
--    move up one to match, the last slot first so no two slots ever hold one code. These orders are
--    the 48-team edition's (from 2026): a past edition of another shape (2022's 32 teams, whose
--    final is stage 6) is history entered once and never synced.
UPDATE "sport_league_competition_slot_provider_mappings" m
SET "provider_value" = v."to_code", "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" s, "sport_league_provider_mappings" lm, "provider_leagues" pl, (VALUES ('FINAL', 'POST:7')) AS v("slot_key", "to_code")
WHERE m."sport_league_competition_slot_id" = s."id" AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND s."key" = v."slot_key" AND m."match_type" = 'PROVIDER_CODE'
  AND lm."id" = m."sport_league_provider_mapping_id" AND pl."id" = lm."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
UPDATE "sport_league_competition_slot_provider_mappings" m
SET "provider_value" = v."to_code", "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" s, "sport_league_provider_mappings" lm, "provider_leagues" pl, (VALUES ('THIRD_PLACE', 'POST:6')) AS v("slot_key", "to_code")
WHERE m."sport_league_competition_slot_id" = s."id" AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND s."key" = v."slot_key" AND m."match_type" = 'PROVIDER_CODE'
  AND lm."id" = m."sport_league_provider_mapping_id" AND pl."id" = lm."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
UPDATE "sport_league_competition_slot_provider_mappings" m
SET "provider_value" = v."to_code", "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" s, "sport_league_provider_mappings" lm, "provider_leagues" pl, (VALUES ('SEMIFINAL', 'POST:5')) AS v("slot_key", "to_code")
WHERE m."sport_league_competition_slot_id" = s."id" AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND s."key" = v."slot_key" AND m."match_type" = 'PROVIDER_CODE'
  AND lm."id" = m."sport_league_provider_mapping_id" AND pl."id" = lm."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
UPDATE "sport_league_competition_slot_provider_mappings" m
SET "provider_value" = v."to_code", "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" s, "sport_league_provider_mappings" lm, "provider_leagues" pl, (VALUES ('QUARTERFINAL', 'POST:4')) AS v("slot_key", "to_code")
WHERE m."sport_league_competition_slot_id" = s."id" AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND s."key" = v."slot_key" AND m."match_type" = 'PROVIDER_CODE'
  AND lm."id" = m."sport_league_provider_mapping_id" AND pl."id" = lm."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
UPDATE "sport_league_competition_slot_provider_mappings" m
SET "provider_value" = v."to_code", "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" s, "sport_league_provider_mappings" lm, "provider_leagues" pl, (VALUES ('ROUND_OF_16', 'POST:3')) AS v("slot_key", "to_code")
WHERE m."sport_league_competition_slot_id" = s."id" AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND s."key" = v."slot_key" AND m."match_type" = 'PROVIDER_CODE'
  AND lm."id" = m."sport_league_provider_mapping_id" AND pl."id" = lm."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
UPDATE "sport_league_competition_slot_provider_mappings" m
SET "provider_value" = v."to_code", "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competition_slots" s, "sport_league_provider_mappings" lm, "provider_leagues" pl, (VALUES ('ROUND_OF_32', 'POST:2')) AS v("slot_key", "to_code")
WHERE m."sport_league_competition_slot_id" = s."id" AND s."sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8' AND s."key" = v."slot_key" AND m."match_type" = 'PROVIDER_CODE'
  AND lm."id" = m."sport_league_provider_mapping_id" AND pl."id" = lm."provider_league_id" AND pl."code" = 'worldcup' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
