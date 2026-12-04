-- League model slice 13c (#2155): NCAA Men's Basketball's major conference tournaments as
-- competitions. Men's only, and the five Derek named (2026-12-03): the ACC, Big 12, Big East,
-- Big Ten and SEC tournaments. Data only: no table, column, enum value or finding kind.
--
-- Each tournament is a competition of a new POSTSEASON_CONFERENCE phase, with:
-- - its conference (joined by the conference's code, never its name), so only that conference's
--   teams are placed in it;
-- - its field from its seats (SEATS: the conference's published bracket, seated by a root admin or
--   the set-bracket-seeds skill; the feed marks no tournament game and sends no seed), and one event;
-- - one slot per round, single games in two halves at a neutral site, matched on BALLDONTLIE by
--   their Season windows (DATE_WINDOW): a game in a round's window is placed only when its teams
--   are seated in the tournament, as the College Football Playoff's are;
-- - one seed group naming the conference, and each seed's starting seat from the conference's
--   published format, a bye being a seat on a later round;
-- - an opening round that does not halve into the next (the Big East's and ACC's three games into
--   four, the Big Ten's two into four) is a PLAY_IN slot whose games' winners fill their later seats
--   by timeless play-in links (#2369, the NBA's play-in path);
-- - the three bracket templates.
--
-- Formats are each conference's 2025-26 tournament (the PR lists the sources to check). The league
-- is found by its id, rows by league, competition code and slot key.

-- The phase, synced.
INSERT INTO "sport_league_phases" ("sport_league_id", "phase", "is_synced", "updated_at")
SELECT '4d18eb42-0049-425e-a8f2-2122324123fc', 'POSTSEASON_CONFERENCE', true, now()
WHERE EXISTS (SELECT 1 FROM "sport_leagues" WHERE "id" = '4d18eb42-0049-425e-a8f2-2122324123fc')
ON CONFLICT DO NOTHING;

-- The five tournaments, each its conference's.
INSERT INTO "sport_league_competitions" (
  "sport_league_id", "sport_league_phase_id", "league_phase", "code", "name", "order_index", "conference_id", "event_grouping", "field_source", "updated_at"
)
SELECT p."sport_league_id", p."id", p."phase", v.code, v.name, v.order_index, conference."id", 'ONE_EVENT', 'SEATS', now()
FROM (VALUES
  ('ACC_TOURNAMENT', 'ACC Tournament', 1, 'ACC'),
  ('BIG_12_TOURNAMENT', 'Big 12 Tournament', 2, 'BIG_12'),
  ('BIG_EAST_TOURNAMENT', 'Big East Tournament', 3, 'BIG_EAST'),
  ('BIG_TEN_TOURNAMENT', 'Big Ten Tournament', 4, 'BIG_TEN'),
  ('SEC_TOURNAMENT', 'SEC Tournament', 5, 'SEC')
) AS v(code, name, order_index, conference_code)
JOIN "sport_league_phases" p ON p."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc' AND p."phase" = 'POSTSEASON_CONFERENCE'
JOIN "sport_league_conferences" conference ON conference."sport_league_id" = p."sport_league_id" AND conference."code" = v.conference_code;

-- Each tournament's rounds: single games in two halves, at a neutral site; the final awards the trophy.
-- No squares: the decision keeps them to the football postseasons and the NCAA finals (#2476).
INSERT INTO "sport_league_competition_slots" (
  "sport_league_id", "sport_league_competition_id", "key", "slot_kind", "week_number", "name", "awards_trophy",
  "squares_eligible", "series_format", "series_games", "pairing", "match_format", "can_end_tied", "period_unit", "period_count",
  "is_neutral_site", "updated_at"
)
SELECT c."sport_league_id", c."id", v.slot_key, v.slot_kind::"PrismaSlotKind", NULL, v.name, v.slot_kind = 'FINAL',
  false, 'SINGLE_GAME', 1, 'FIXED', 'HEAD_TO_HEAD', false, 'HALF', 2, true, now()
FROM (VALUES
  ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 'PLAY_IN', 'First Round'),
  ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 'ROUND_OF_16', 'Second Round'),
  ('ACC_TOURNAMENT', 'ACC_QUARTERFINAL', 'QUARTERFINAL', 'Quarterfinals'),
  ('ACC_TOURNAMENT', 'ACC_SEMIFINAL', 'SEMIFINAL', 'Semifinals'),
  ('ACC_TOURNAMENT', 'ACC_FINAL', 'FINAL', 'Championship'),
  ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 'ROUND_OF_32', 'First Round'),
  ('BIG_12_TOURNAMENT', 'BIG_12_SECOND_ROUND', 'ROUND_OF_16', 'Second Round'),
  ('BIG_12_TOURNAMENT', 'BIG_12_QUARTERFINAL', 'QUARTERFINAL', 'Quarterfinals'),
  ('BIG_12_TOURNAMENT', 'BIG_12_SEMIFINAL', 'SEMIFINAL', 'Semifinals'),
  ('BIG_12_TOURNAMENT', 'BIG_12_FINAL', 'FINAL', 'Championship'),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 'PLAY_IN', 'First Round'),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 'QUARTERFINAL', 'Quarterfinals'),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_SEMIFINAL', 'SEMIFINAL', 'Semifinals'),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FINAL', 'FINAL', 'Championship'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_FIRST_ROUND', 'PLAY_IN', 'First Round'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 'ROUND_OF_32', 'Second Round'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_THIRD_ROUND', 'ROUND_OF_16', 'Third Round'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_QUARTERFINAL', 'QUARTERFINAL', 'Quarterfinals'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SEMIFINAL', 'SEMIFINAL', 'Semifinals'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_FINAL', 'FINAL', 'Championship'),
  ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 'ROUND_OF_32', 'First Round'),
  ('SEC_TOURNAMENT', 'SEC_SECOND_ROUND', 'ROUND_OF_16', 'Second Round'),
  ('SEC_TOURNAMENT', 'SEC_QUARTERFINAL', 'QUARTERFINAL', 'Quarterfinals'),
  ('SEC_TOURNAMENT', 'SEC_SEMIFINAL', 'SEMIFINAL', 'Semifinals'),
  ('SEC_TOURNAMENT', 'SEC_FINAL', 'FINAL', 'Championship')
) AS v(code, slot_key, slot_kind, name)
JOIN "sport_league_competitions" c ON c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc' AND c."code" = v.code;

-- Matched on BALLDONTLIE (provider league `ncaab`) by each round's Season window.
INSERT INTO "sport_league_competition_slot_provider_mappings" ("sport_league_id", "sport_league_competition_slot_id", "sport_league_provider_mapping_id", "match_type", "provider_value", "updated_at")
SELECT sl."sport_league_id", sl."id", m."id", 'DATE_WINDOW', NULL, now()
FROM "sport_league_competition_slots" sl
JOIN "sport_league_competitions" c ON c."id" = sl."sport_league_competition_id"
JOIN "provider_leagues" pl ON pl."code" = 'ncaab' AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
JOIN "sport_league_provider_mappings" m ON m."sport_league_id" = sl."sport_league_id" AND m."provider_league_id" = pl."id"
WHERE sl."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND c."code" IN ('ACC_TOURNAMENT', 'BIG_12_TOURNAMENT', 'BIG_EAST_TOURNAMENT', 'BIG_TEN_TOURNAMENT', 'SEC_TOURNAMENT');

-- One seed group each: the conference's seeds. Its name holds every Season.
INSERT INTO "sport_league_competition_seed_groups" ("sport_league_id", "sport_league_competition_id", "code", "name", "description", "order_index", "conference_id", "named_per_season", "updated_at")
SELECT c."sport_league_id", c."id", v.group_code, v.name, 'The conference''s seeds, from its published tournament bracket.', 1, c."conference_id", false, now()
FROM (VALUES
  ('ACC_TOURNAMENT', 'ACC', 'ACC'),
  ('BIG_12_TOURNAMENT', 'BIG_12', 'Big 12'),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST', 'Big East'),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN', 'Big Ten'),
  ('SEC_TOURNAMENT', 'SEC', 'SEC')
) AS v(code, group_code, name)
JOIN "sport_league_competitions" c ON c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc' AND c."code" = v.code;

-- Each seed's starting seat, the better seed on side 1. In a round of as many games as the one
-- before it, the seed waiting there (a bye) holds side 1 and the earlier game's winner takes side
-- 2 by the generic rule (game n feeds game n). A PLAY_IN round's seeds also hold the later seat
-- their game's winner fills, by the links below.
--   ACC (15 teams): first round 12-13, 10-15, 11-14; second round 8-9, 5-12, 7-10, 6-11;
--     quarterfinals 1, 4, 2 and 3 wait for the second round's winners.
--   Big 12 and SEC (16 teams): first round 9-16, 12-13, 10-15, 11-14; second round 8, 5, 7 and 6
--     wait; quarterfinals 1, 4, 2 and 3 wait.
--   Big East (11 teams): first round 8-9, 7-10, 6-11; quarterfinals 1-8, 4-5, 2-7, 3-6.
--   Big Ten (18 teams): first round 16-17, 15-18; second round 9-16, 12-13, 10-15, 11-14; third
--     round 8, 5, 7 and 6 wait; quarterfinals 1, 4, 2 and 3 wait.
CREATE TEMPORARY TABLE "conference_tournament_seats" ("code" TEXT, "slot_key" TEXT, "seed" INT, "match_number" INT, "side_number" INT) ON COMMIT DROP;
INSERT INTO "conference_tournament_seats" VALUES
  ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 12, 1, 1), ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 13, 1, 2),
  ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 10, 2, 1), ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 15, 2, 2),
  ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 11, 3, 1), ('ACC_TOURNAMENT', 'ACC_FIRST_ROUND', 14, 3, 2),
  ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 8, 1, 1), ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 9, 1, 2),
  ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 5, 2, 1), ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 12, 2, 2),
  ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 7, 3, 1), ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 10, 3, 2),
  ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 6, 4, 1), ('ACC_TOURNAMENT', 'ACC_SECOND_ROUND', 11, 4, 2),
  ('ACC_TOURNAMENT', 'ACC_QUARTERFINAL', 1, 1, 1), ('ACC_TOURNAMENT', 'ACC_QUARTERFINAL', 4, 2, 1),
  ('ACC_TOURNAMENT', 'ACC_QUARTERFINAL', 2, 3, 1), ('ACC_TOURNAMENT', 'ACC_QUARTERFINAL', 3, 4, 1),
  ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 9, 1, 1), ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 16, 1, 2),
  ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 12, 2, 1), ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 13, 2, 2),
  ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 10, 3, 1), ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 15, 3, 2),
  ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 11, 4, 1), ('BIG_12_TOURNAMENT', 'BIG_12_FIRST_ROUND', 14, 4, 2),
  ('BIG_12_TOURNAMENT', 'BIG_12_SECOND_ROUND', 8, 1, 1), ('BIG_12_TOURNAMENT', 'BIG_12_SECOND_ROUND', 5, 2, 1),
  ('BIG_12_TOURNAMENT', 'BIG_12_SECOND_ROUND', 7, 3, 1), ('BIG_12_TOURNAMENT', 'BIG_12_SECOND_ROUND', 6, 4, 1),
  ('BIG_12_TOURNAMENT', 'BIG_12_QUARTERFINAL', 1, 1, 1), ('BIG_12_TOURNAMENT', 'BIG_12_QUARTERFINAL', 4, 2, 1),
  ('BIG_12_TOURNAMENT', 'BIG_12_QUARTERFINAL', 2, 3, 1), ('BIG_12_TOURNAMENT', 'BIG_12_QUARTERFINAL', 3, 4, 1),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 8, 1, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 9, 1, 2),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 7, 2, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 10, 2, 2),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 6, 3, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_FIRST_ROUND', 11, 3, 2),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 1, 1, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 8, 1, 2),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 4, 2, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 5, 2, 2),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 2, 3, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 7, 3, 2),
  ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 3, 4, 1), ('BIG_EAST_TOURNAMENT', 'BIG_EAST_QUARTERFINAL', 6, 4, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_FIRST_ROUND', 16, 1, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_FIRST_ROUND', 17, 1, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_FIRST_ROUND', 15, 2, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_FIRST_ROUND', 18, 2, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 9, 1, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 16, 1, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 12, 2, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 13, 2, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 10, 3, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 15, 3, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 11, 4, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_SECOND_ROUND', 14, 4, 2),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_THIRD_ROUND', 8, 1, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_THIRD_ROUND', 5, 2, 1),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_THIRD_ROUND', 7, 3, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_THIRD_ROUND', 6, 4, 1),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_QUARTERFINAL', 1, 1, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_QUARTERFINAL', 4, 2, 1),
  ('BIG_TEN_TOURNAMENT', 'BIG_TEN_QUARTERFINAL', 2, 3, 1), ('BIG_TEN_TOURNAMENT', 'BIG_TEN_QUARTERFINAL', 3, 4, 1),
  ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 9, 1, 1), ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 16, 1, 2),
  ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 12, 2, 1), ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 13, 2, 2),
  ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 10, 3, 1), ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 15, 3, 2),
  ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 11, 4, 1), ('SEC_TOURNAMENT', 'SEC_FIRST_ROUND', 14, 4, 2),
  ('SEC_TOURNAMENT', 'SEC_SECOND_ROUND', 8, 1, 1), ('SEC_TOURNAMENT', 'SEC_SECOND_ROUND', 5, 2, 1),
  ('SEC_TOURNAMENT', 'SEC_SECOND_ROUND', 7, 3, 1), ('SEC_TOURNAMENT', 'SEC_SECOND_ROUND', 6, 4, 1),
  ('SEC_TOURNAMENT', 'SEC_QUARTERFINAL', 1, 1, 1), ('SEC_TOURNAMENT', 'SEC_QUARTERFINAL', 4, 2, 1),
  ('SEC_TOURNAMENT', 'SEC_QUARTERFINAL', 2, 3, 1), ('SEC_TOURNAMENT', 'SEC_QUARTERFINAL', 3, 4, 1);

INSERT INTO "sport_league_competition_slot_bracket_seats" ("sport_league_competition_id", "sport_league_competition_slot_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT c."id", s."id", g."id", x."seed", x."match_number", x."side_number", now()
FROM "conference_tournament_seats" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc' AND c."code" = x."code"
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = x."slot_key"
JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = c."id";

-- Each PLAY_IN game's winner fills the seat of the better seed it was played for: the ACC's three
-- second-round seats 12, 10 and 11; the Big East's quarterfinal seats 8, 7 and 6; the Big Ten's
-- second-round seats 16 and 15.
CREATE TEMPORARY TABLE "conference_tournament_play_in_links" ("code" TEXT, "match_number" INT, "to_slot_key" TEXT, "to_seed" INT) ON COMMIT DROP;
INSERT INTO "conference_tournament_play_in_links" VALUES
  ('ACC_TOURNAMENT', 1, 'ACC_SECOND_ROUND', 12), ('ACC_TOURNAMENT', 2, 'ACC_SECOND_ROUND', 10), ('ACC_TOURNAMENT', 3, 'ACC_SECOND_ROUND', 11),
  ('BIG_EAST_TOURNAMENT', 1, 'BIG_EAST_QUARTERFINAL', 8), ('BIG_EAST_TOURNAMENT', 2, 'BIG_EAST_QUARTERFINAL', 7), ('BIG_EAST_TOURNAMENT', 3, 'BIG_EAST_QUARTERFINAL', 6),
  ('BIG_TEN_TOURNAMENT', 1, 'BIG_TEN_SECOND_ROUND', 16), ('BIG_TEN_TOURNAMENT', 2, 'BIG_TEN_SECOND_ROUND', 15);

INSERT INTO "sport_league_competition_play_in_links" ("sport_league_competition_id", "slot_id", "match_number", "outcome", "to_definition_seat_id", "to_match_number", "to_side_number", "updated_at")
SELECT c."id", play_in."id", x."match_number", 'WINNER', seat."id", NULL, NULL, now()
FROM "conference_tournament_play_in_links" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc' AND c."code" = x."code"
JOIN "sport_league_competition_slots" play_in ON play_in."sport_league_competition_id" = c."id" AND play_in."slot_kind" = 'PLAY_IN'
JOIN "sport_league_competition_slots" target ON target."sport_league_competition_id" = c."id" AND target."key" = x."to_slot_key"
JOIN "sport_league_competition_slot_bracket_seats" seat ON seat."sport_league_competition_slot_id" = target."id" AND seat."seed" = x."to_seed";

-- Every Season has the new phase and the five competitions, as every Season has every phase and
-- competition (#2153), with a real slot of each round copying its definition's series format, its
-- seats (no team yet) and its play-in links.
INSERT INTO "sport_league_season_phases" ("sport_league_id", "sport_league_season_id", "sport_league_phase_id", "updated_at")
SELECT s."sport_league_id", s."id", p."id", now()
FROM "sport_league_seasons" s
JOIN "sport_league_phases" p ON p."sport_league_id" = s."sport_league_id" AND p."phase" = 'POSTSEASON_CONFERENCE'
WHERE s."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND NOT EXISTS (SELECT 1 FROM "sport_league_season_phases" have WHERE have."sport_league_season_id" = s."id" AND have."sport_league_phase_id" = p."id");

INSERT INTO "sport_league_season_competitions" ("sport_league_id", "sport_league_season_id", "sport_league_phase_id", "sport_league_competition_id", "updated_at")
SELECT sp."sport_league_id", sp."sport_league_season_id", sp."sport_league_phase_id", c."id", now()
FROM "sport_league_season_phases" sp
JOIN "sport_league_competitions" c ON c."sport_league_phase_id" = sp."sport_league_phase_id"
WHERE sp."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND c."code" IN ('ACC_TOURNAMENT', 'BIG_12_TOURNAMENT', 'BIG_EAST_TOURNAMENT', 'BIG_TEN_TOURNAMENT', 'SEC_TOURNAMENT');

INSERT INTO "sport_league_season_competition_slots" (
  "sport_league_id", "sport_league_season_id", "sport_league_season_competition_id", "sport_league_competition_slot_id",
  "series_format", "series_games", "pairing", "updated_at"
)
SELECT sc."sport_league_id", sc."sport_league_season_id", sc."id", d."id", d."series_format", d."series_games", d."pairing", now()
FROM "sport_league_season_competitions" sc
JOIN "sport_league_competitions" c ON c."id" = sc."sport_league_competition_id"
JOIN "sport_league_competition_slots" d ON d."sport_league_competition_id" = c."id"
WHERE sc."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND c."code" IN ('ACC_TOURNAMENT', 'BIG_12_TOURNAMENT', 'BIG_EAST_TOURNAMENT', 'BIG_TEN_TOURNAMENT', 'SEC_TOURNAMENT');

INSERT INTO "sport_league_season_competition_slot_bracket_seats" ("sport_league_id", "sport_league_competition_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id", "sport_league_season_id", "sport_league_season_competition_id", "is_test_data", "definition_seat_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT ss."sport_league_id", seat."sport_league_competition_id", seat."sport_league_competition_slot_id", ss."id", ss."sport_league_season_id", ss."sport_league_season_competition_id", ss."is_test_data", seat."id", seat."seed_group_id", seat."seed", seat."match_number", seat."starting_side_number", now()
FROM "sport_league_competition_slot_bracket_seats" seat
JOIN "sport_league_competitions" c ON c."id" = seat."sport_league_competition_id"
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = seat."sport_league_competition_slot_id"
WHERE c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND c."code" IN ('ACC_TOURNAMENT', 'BIG_12_TOURNAMENT', 'BIG_EAST_TOURNAMENT', 'BIG_TEN_TOURNAMENT', 'SEC_TOURNAMENT');

INSERT INTO "sport_league_season_competition_play_in_links" ("sport_league_season_competition_id", "season_slot_id", "match_number", "outcome", "to_season_seat_id", "to_match_number", "to_side_number", "definition_link_id", "updated_at")
SELECT ss."sport_league_season_competition_id", ss."id", link."match_number", link."outcome", season_seat."id", link."to_match_number", link."to_side_number", link."id", now()
FROM "sport_league_competition_play_in_links" link
JOIN "sport_league_competitions" c ON c."id" = link."sport_league_competition_id"
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = link."slot_id"
JOIN "sport_league_season_competition_slot_bracket_seats" season_seat ON season_seat."definition_seat_id" = link."to_definition_seat_id"
  AND season_seat."sport_league_season_competition_id" = ss."sport_league_season_competition_id"
  AND season_seat."is_test_data" = ss."is_test_data"
WHERE c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND c."code" IN ('ACC_TOURNAMENT', 'BIG_12_TOURNAMENT', 'BIG_EAST_TOURNAMENT', 'BIG_TEN_TOURNAMENT', 'SEC_TOURNAMENT');

-- 2026-27's windows, best guesses from each tournament's usual days until a root admin sets them from
-- the published schedule: one US day per round, from 10:00 UTC to 10:00 UTC the next day, so no two
-- rounds of a tournament overlap. Selection Sunday is March 14, 2027.
-- Data rule: every conference round's window ends before the First Four (here Mar 15, 10:00 UTC), so
-- no NCAA Tournament game the feed's games read carries is ever placed in a conference round.
UPDATE "sport_league_season_competition_slots" AS s
SET "window_starts_at" = v.starts_at::timestamptz, "window_ends_at" = v.starts_at::timestamptz + interval '1 day',
  "window_status" = 'TENTATIVE', "updated_at" = now()
FROM (VALUES
  ('ACC_FIRST_ROUND', '2027-03-09T10:00:00Z'), ('ACC_SECOND_ROUND', '2027-03-10T10:00:00Z'), ('ACC_QUARTERFINAL', '2027-03-11T10:00:00Z'),
  ('ACC_SEMIFINAL', '2027-03-12T10:00:00Z'), ('ACC_FINAL', '2027-03-13T10:00:00Z'),
  ('BIG_12_FIRST_ROUND', '2027-03-09T10:00:00Z'), ('BIG_12_SECOND_ROUND', '2027-03-10T10:00:00Z'), ('BIG_12_QUARTERFINAL', '2027-03-11T10:00:00Z'),
  ('BIG_12_SEMIFINAL', '2027-03-12T10:00:00Z'), ('BIG_12_FINAL', '2027-03-13T10:00:00Z'),
  ('BIG_EAST_FIRST_ROUND', '2027-03-10T10:00:00Z'), ('BIG_EAST_QUARTERFINAL', '2027-03-11T10:00:00Z'),
  ('BIG_EAST_SEMIFINAL', '2027-03-12T10:00:00Z'), ('BIG_EAST_FINAL', '2027-03-13T10:00:00Z'),
  ('BIG_TEN_FIRST_ROUND', '2027-03-09T10:00:00Z'), ('BIG_TEN_SECOND_ROUND', '2027-03-10T10:00:00Z'), ('BIG_TEN_THIRD_ROUND', '2027-03-11T10:00:00Z'),
  ('BIG_TEN_QUARTERFINAL', '2027-03-12T10:00:00Z'), ('BIG_TEN_SEMIFINAL', '2027-03-13T10:00:00Z'), ('BIG_TEN_FINAL', '2027-03-14T10:00:00Z'),
  ('SEC_FIRST_ROUND', '2027-03-10T10:00:00Z'), ('SEC_SECOND_ROUND', '2027-03-11T10:00:00Z'), ('SEC_QUARTERFINAL', '2027-03-12T10:00:00Z'),
  ('SEC_SEMIFINAL', '2027-03-13T10:00:00Z'), ('SEC_FINAL', '2027-03-14T10:00:00Z')
) AS v(slot_key, starts_at),
  "sport_league_seasons" AS season,
  "sport_league_competition_slots" AS definition
WHERE season."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc'
  AND season."championship_year" = 2027
  AND definition."sport_league_id" = season."sport_league_id"
  AND definition."key" = v.slot_key
  AND s."sport_league_season_id" = season."id"
  AND s."sport_league_competition_slot_id" = definition."id"
  AND s."is_test_data" = false;

-- The three bracket templates of each tournament (#2164), picked from its first round after any
-- play-in round to its final. The NCAA Tournament's Full bracket stays the league's one default.
CREATE TEMPORARY TABLE "conference_tournament_templates" ("code" TEXT, "key_prefix" TEXT, "first_round" TEXT, "doubled_to" INT) ON COMMIT DROP;
INSERT INTO "conference_tournament_templates" VALUES
  ('ACC_TOURNAMENT', 'acc-tournament', 'Second Round', 8),
  ('BIG_12_TOURNAMENT', 'big-12-tournament', 'First Round', 16),
  ('BIG_EAST_TOURNAMENT', 'big-east-tournament', 'Quarterfinals', 4),
  ('BIG_TEN_TOURNAMENT', 'big-ten-tournament', 'Second Round', 16),
  ('SEC_TOURNAMENT', 'sec-tournament', 'First Round', 16);

CREATE TEMPORARY TABLE "conference_tournament_template_kinds" ("suffix" TEXT, "label" TEXT, "round_multiplier" INT, "upset_bonus_per_seed" INT, "sort_offset" INT) ON COMMIT DROP;
INSERT INTO "conference_tournament_template_kinds" VALUES
  ('bracket-straight-up', '1 point a pick', 1, 0, 0),
  ('bracket-doubling', 'doubling points', 2, 0, 1),
  ('bracket-doubling-upset-bonus', 'doubling + upset bonus', 2, 1, 2);

CREATE TEMPORARY TABLE "conference_tournament_new_templates" ON COMMIT DROP AS
SELECT gen_random_uuid() AS "template_id", gen_random_uuid() AS "configuration_id", c."id" AS "competition_id", c."order_index",
  t."key_prefix" || '-' || k."suffix" AS "template_key", 'Bracket: ' || c."name" || ', ' || k."label" AS "name",
  'Pick the winner of every game to the final before the first one starts. A right pick scores 1 point '
    || CASE WHEN k."round_multiplier" = 1 THEN 'in every round.'
       ELSE 'in the ' || t."first_round" || ', doubling each round to ' || t."doubled_to" || ' for the Championship'
         || CASE WHEN k."upset_bonus_per_seed" > 0 THEN ', plus the seed difference for an upset.' ELSE '.' END
       END AS "description",
  k."round_multiplier", k."upset_bonus_per_seed", 9 + (c."order_index" - 1) * 3 + k."sort_offset" AS "sort_order"
FROM "conference_tournament_templates" t
JOIN "sport_league_competitions" c ON c."sport_league_id" = '4d18eb42-0049-425e-a8f2-2122324123fc' AND c."code" = t."code"
CROSS JOIN "conference_tournament_template_kinds" k;

INSERT INTO "contest_scoring_configurations" ("id", "updated_at", "scoring_definition")
SELECT "configuration_id", now(), 'KNOCKOUT_ROUND_POINTS' FROM "conference_tournament_new_templates";

INSERT INTO "contest_scoring_game_points" ("configuration_id", "scoring_definition", "points_per_win", "round_multiplier", "upset_bonus_per_seed", "pick_basis", "updated_at")
SELECT "configuration_id", 'KNOCKOUT_ROUND_POINTS', 1, "round_multiplier", "upset_bonus_per_seed", 'STRAIGHT_UP', now() FROM "conference_tournament_new_templates";

INSERT INTO "contest_scoring_tiebreakers" ("configuration_id", "kind", "min", "max", "updated_at")
SELECT "configuration_id", 'GAME_TOTAL_POINTS', 0, 999, now() FROM "conference_tournament_new_templates";

INSERT INTO "contest_config_templates" ("id", "sport_league_id", "contest_type", "template_key", "name", "description", "sort_order", "is_default", "active", "config_json", "coverage_mode", "scoring_configuration_id", "updated_at")
SELECT "template_id", '4d18eb42-0049-425e-a8f2-2122324123fc', 'BRACKET', "template_key", "name", "description", "sort_order", false, true,
  '{"contestType": "BRACKET", "maxEntriesPerSquad": 1}'::jsonb, 'ALL_LISTED', "configuration_id", now()
FROM "conference_tournament_new_templates";

INSERT INTO "contest_config_template_slots" ("sport_league_id", "template_id", "sport_league_competition_slot_id")
SELECT '4d18eb42-0049-425e-a8f2-2122324123fc', n."template_id", s."id"
FROM "conference_tournament_new_templates" n
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = n."competition_id" AND s."slot_kind" <> 'PLAY_IN';
