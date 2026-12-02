-- 10h.2f.1b (#2350): the NCAA men's and women's basketball tournaments take their brackets from
-- their seats, as every seated postseason does. Each region holds seeds 1 to 16 on the round of 64,
-- paired as the NCAA publishes its bracket format: 1 v 16, 8 v 9, 5 v 12, 4 v 13, 6 v 11, 3 v 14,
-- 7 v 10, 2 v 15, the better seed on side 1. Region n plays matches 8n-7 to 8n, so the generic rule
-- sends Region 1's winner to meet Region 2's in the first national semifinal and Region 3's to meet
-- Region 4's in the second. Which real region ("East", a host city) is Region n is the Season's,
-- named with the seats on Selection Sunday (10h.2f.1). The First Four's seats come with the play-in
-- links (10h.2f.2). A league, competition, slot or group missing from this database is skipped.

CREATE TEMPORARY TABLE "ncaa_seats" ("sport_league_id" UUID, "group_code" TEXT, "seed" INT, "match_number" INT, "side_number" INT) ON COMMIT DROP;
INSERT INTO "ncaa_seats"
SELECT l."league_id"::UUID, 'REGION_' || r."n", p."seed", (r."n" - 1) * 8 + p."match_in_region", p."side_number"
FROM (VALUES
  ('4d18eb42-0049-425e-a8f2-2122324123fc'), -- NCAA Men's Basketball
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46')  -- NCAA Women's Basketball
) AS l("league_id")
CROSS JOIN (VALUES (1), (2), (3), (4)) AS r("n")
CROSS JOIN (VALUES
  (1, 1, 1), (16, 1, 2),
  (8, 2, 1), (9, 2, 2),
  (5, 3, 1), (12, 3, 2),
  (4, 4, 1), (13, 4, 2),
  (6, 5, 1), (11, 5, 2),
  (3, 6, 1), (14, 6, 2),
  (7, 7, 1), (10, 7, 2),
  (2, 8, 1), (15, 8, 2)
) AS p("seed", "match_in_region", "side_number");

INSERT INTO "sport_league_competition_slot_bracket_seats" ("sport_league_competition_id", "sport_league_competition_slot_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT c."id", s."id", g."id", x."seed", x."match_number", x."side_number", CURRENT_TIMESTAMP
FROM "ncaa_seats" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = x."sport_league_id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = 'ROUND_OF_64'
JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = c."id" AND g."code" = x."group_code";

-- Every existing Season slot of those round-of-64 definitions takes a copy of its seats, no team
-- yet: a root admin or the set-bracket-seeds skill seats the committee's bracket each Season.
INSERT INTO "sport_league_season_competition_slot_bracket_seats" ("sport_league_id", "sport_league_competition_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id", "sport_league_season_id", "sport_league_season_competition_id", "is_test_data", "definition_seat_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT ss."sport_league_id", seat."sport_league_competition_id", seat."sport_league_competition_slot_id", ss."id", ss."sport_league_season_id", ss."sport_league_season_competition_id", ss."is_test_data", seat."id", seat."seed_group_id", seat."seed", seat."match_number", seat."starting_side_number", CURRENT_TIMESTAMP
FROM "sport_league_competition_slot_bracket_seats" seat
JOIN "ncaa_seats" x ON TRUE
JOIN "sport_league_competition_seed_groups" g ON g."id" = seat."seed_group_id" AND g."code" = x."group_code" AND g."sport_league_id" = x."sport_league_id"
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = seat."sport_league_competition_slot_id"
WHERE seat."seed" = x."seed" AND seat."match_number" = x."match_number"
  AND NOT EXISTS (SELECT 1 FROM "sport_league_season_competition_slot_bracket_seats" have WHERE have."definition_seat_id" = seat."id" AND have."sport_league_season_competition_slot_id" = ss."id");
