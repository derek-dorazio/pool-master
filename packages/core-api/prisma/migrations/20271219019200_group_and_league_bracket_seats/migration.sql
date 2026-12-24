-- #3693 part 2: bracket seats for four more postseasons whose published formats fix every
-- starting place (architecture ruling on #3693: a competition is seated when its format fixes
-- every first-round place). Each is the format of the competition's next edition, as the
-- definitions describe the current format only.
--
-- NWSL playoffs: the top eight, seeded 1 to 8 across the league; 1 v 8 and 4 v 5 in one half of
--   the quarterfinals, 2 v 7 and 3 v 6 in the other; no reseeding (NWSL playoffs, since 2024).
-- NCAA men's hockey: four regionals of four, which the committee names each Season (REGION_1 to
--   REGION_4, already in the model); each regional plays 1 v 4 and 2 v 3, its winner meeting the
--   next region's in the Frozen Four (REGION_1 v REGION_2, REGION_3 v REGION_4).
-- UEFA Euro: six groups of four; the round of 16 by UEFA's fixed grid (Euro 2024 and Euro 2028):
--   match 1 1B v a third, 2 1A v 2C, 3 1F v a third, 4 2D v 2E, 5 1E v a third, 6 1D v 2F,
--   7 1C v a third, 8 2A v 2B. Which group each of the four best thirds comes from depends on which
--   thirds qualify, so those four seats hold seed 3 with no group: each Season sets its group with
--   its team, as the World Cup's round-of-32 thirds do.
-- Copa América: four groups of four; the quarterfinals 1A v 2B, 1B v 2A, 1C v 2D, 1D v 2C (2024).
--
-- In every competition the bracket is fixed, the better seed (a group winner) is on side 1, and
-- matches 2n-1 and 2n feed match n of the next round.
--
-- Sources: Wikipedia's 2025 NWSL season and NWSL playoffs pages; the 2026 NCAA Division I men's
-- ice hockey tournament page; UEFA Euro 2024, its knockout stage, and UEFA Euro 2028; 2024 Copa
-- América and its knockout stage.

-- The seed groups: a soccer tournament's groups, and NWSL's league-wide group.
INSERT INTO sport_league_competition_seed_groups (id, sport_league_id, sport_league_competition_id, code, name, description, order_index, conference_id, named_per_season, created_at, updated_at)
SELECT gen_random_uuid(), competition.sport_league_id, competition.id, 'GROUP_' || letter.code, 'Group ' || letter.code, groups.description, letter.order_index, NULL, false, now(), now()
FROM (VALUES
  ('euro', 6, 'A Euro group of four. Its winner and runner-up reach the round of 16, as may its third-placed team.'),
  ('copa-america', 4, 'A Copa América group of four. Its winner and runner-up reach the quarterfinals.')
) AS groups (url_segment, group_count, description)
JOIN sport_leagues league ON league.url_segment = groups.url_segment
JOIN sport_league_competitions competition ON competition.sport_league_id = league.id AND competition.code = 'POSTSEASON'
CROSS JOIN (VALUES ('A', 1), ('B', 2), ('C', 3), ('D', 4), ('E', 5), ('F', 6), ('G', 7), ('H', 8)) AS letter (code, order_index)
WHERE letter.order_index <= groups.group_count;

INSERT INTO sport_league_competition_seed_groups (id, sport_league_id, sport_league_competition_id, code, name, description, order_index, conference_id, named_per_season, created_at, updated_at)
SELECT gen_random_uuid(), competition.sport_league_id, competition.id, 'LEAGUE', 'NWSL', 'The NWSL''s eight playoff teams, seeded 1 to 8 across the league.', 1, NULL, false, now(), now()
FROM sport_league_competitions competition
JOIN sport_leagues league ON league.id = competition.sport_league_id AND league.url_segment = 'nwsl'
WHERE competition.code = 'POSTSEASON';

-- The seats: each league's first-round slot, by (group code, seed, match, side). A null group with
-- a seed is a seat whose group the Season sets (a Euro third-placed team's).
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, grp.id, seat.seed, seat.match_number, seat.side, now(), now()
FROM (VALUES
  ('nwsl', 'QUARTERFINAL', 'LEAGUE', 1, 1, 1), ('nwsl', 'QUARTERFINAL', 'LEAGUE', 8, 1, 2),
  ('nwsl', 'QUARTERFINAL', 'LEAGUE', 4, 2, 1), ('nwsl', 'QUARTERFINAL', 'LEAGUE', 5, 2, 2),
  ('nwsl', 'QUARTERFINAL', 'LEAGUE', 2, 3, 1), ('nwsl', 'QUARTERFINAL', 'LEAGUE', 7, 3, 2),
  ('nwsl', 'QUARTERFINAL', 'LEAGUE', 3, 4, 1), ('nwsl', 'QUARTERFINAL', 'LEAGUE', 6, 4, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_1', 1, 1, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_1', 4, 1, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_1', 2, 2, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_1', 3, 2, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_2', 1, 3, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_2', 4, 3, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_2', 2, 4, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_2', 3, 4, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_3', 1, 5, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_3', 4, 5, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_3', 2, 6, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_3', 3, 6, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_4', 1, 7, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_4', 4, 7, 2),
  ('ncaamh', 'ROUND_OF_16', 'REGION_4', 2, 8, 1), ('ncaamh', 'ROUND_OF_16', 'REGION_4', 3, 8, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_B', 1, 1, 1), ('euro', 'ROUND_OF_16', NULL, 3, 1, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_A', 1, 2, 1), ('euro', 'ROUND_OF_16', 'GROUP_C', 2, 2, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_F', 1, 3, 1), ('euro', 'ROUND_OF_16', NULL, 3, 3, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_D', 2, 4, 1), ('euro', 'ROUND_OF_16', 'GROUP_E', 2, 4, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_E', 1, 5, 1), ('euro', 'ROUND_OF_16', NULL, 3, 5, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_D', 1, 6, 1), ('euro', 'ROUND_OF_16', 'GROUP_F', 2, 6, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_C', 1, 7, 1), ('euro', 'ROUND_OF_16', NULL, 3, 7, 2),
  ('euro', 'ROUND_OF_16', 'GROUP_A', 2, 8, 1), ('euro', 'ROUND_OF_16', 'GROUP_B', 2, 8, 2),
  ('copa-america', 'QUARTERFINAL', 'GROUP_A', 1, 1, 1), ('copa-america', 'QUARTERFINAL', 'GROUP_B', 2, 1, 2),
  ('copa-america', 'QUARTERFINAL', 'GROUP_B', 1, 2, 1), ('copa-america', 'QUARTERFINAL', 'GROUP_A', 2, 2, 2),
  ('copa-america', 'QUARTERFINAL', 'GROUP_C', 1, 3, 1), ('copa-america', 'QUARTERFINAL', 'GROUP_D', 2, 3, 2),
  ('copa-america', 'QUARTERFINAL', 'GROUP_D', 1, 4, 1), ('copa-america', 'QUARTERFINAL', 'GROUP_C', 2, 4, 2)
) AS seat (url_segment, slot_key, group_code, seed, match_number, side)
JOIN sport_leagues league ON league.url_segment = seat.url_segment
JOIN sport_league_competitions competition ON competition.sport_league_id = league.id AND competition.code = 'POSTSEASON'
JOIN sport_league_competition_slots slot ON slot.sport_league_competition_id = competition.id AND slot.key = seat.slot_key
LEFT JOIN sport_league_competition_seed_groups grp ON grp.sport_league_competition_id = competition.id AND grp.code = seat.group_code;

-- Season slots already made from these definitions take their copies now, with no team, as a
-- slot made later takes them when it is made. Only real slots exist before this migration.
INSERT INTO sport_league_season_competition_slot_bracket_seats (id, sport_league_id, sport_league_competition_id, sport_league_competition_slot_id, sport_league_season_competition_slot_id, sport_league_season_id, sport_league_season_competition_id, is_test_data, definition_seat_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), season_slot.sport_league_id, seat.sport_league_competition_id, seat.sport_league_competition_slot_id, season_slot.id, season_slot.sport_league_season_id, season_slot.sport_league_season_competition_id, season_slot.is_test_data, seat.id, seat.seed_group_id, seat.seed, seat.match_number, seat.starting_side_number, now(), now()
FROM sport_league_competition_slot_bracket_seats seat
JOIN sport_league_competition_slots slot ON slot.id = seat.sport_league_competition_slot_id
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment IN ('nwsl', 'ncaamh', 'euro', 'copa-america')
JOIN sport_league_season_competition_slots season_slot ON season_slot.sport_league_competition_slot_id = slot.id AND NOT season_slot.is_test_data;
