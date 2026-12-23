-- #3695: the NCAA Division I soccer tournaments' seats, by their published formats, with the
-- unseeded seat (a match and side with no seed and no group, whose team each Season's bracket
-- names). The selection committee places every team, but seeds only some, so a seeded bracket's
-- first round holds unseeded places beside, or against, the seeds (architecture ruling on #3695).
--
-- Men's: a 48-team field, 16 national seeds, which start in the second round. The first round's
-- 32 places are unseeded, each match's winner meeting a seed in the second round, and the bracket
-- is fixed: seed s's second-round winner meets seed 17 - s's in the third round (1 v 16, 8 v 9,
-- 4 v 13, 5 v 12, 2 v 15, 7 v 10, 3 v 14, 6 v 11), and so on to the College Cup.
--
-- Women's: a 64-team field in four brackets of eight seeds each, every seed meeting an unseeded
-- team in the first round; in each bracket the 1 v 8 winners' side meets the 4 v 5 side and the
-- 3 v 6 side meets the 2 v 7 side, and brackets 1 and 2, then 3 and 4, meet in the semifinals.
--
-- Sources: the NCAA's 2025 Division I men's and women's soccer championship brackets as
-- published, and Wikipedia's 2025 NCAA Division I men's and women's soccer tournament pages.

-- The men's league-wide seed group: a seed is a national seed, never a region's.
INSERT INTO sport_league_competition_seed_groups (id, sport_league_id, sport_league_competition_id, code, name, description, order_index, conference_id, named_per_season, created_at, updated_at)
SELECT gen_random_uuid(), competition.sport_league_id, competition.id, 'NATIONAL', 'National seeds',
  'The tournament''s 16 national seeds, placed by the selection committee: each starts in the second round against a first-round winner.',
  1, NULL, false, now(), now()
FROM sport_league_competitions competition
JOIN sport_leagues league ON league.id = competition.sport_league_id AND league.url_segment = 'ncaams'
WHERE competition.code = 'POSTSEASON';

-- Men's first round: 16 matches of two unseeded places; match n's winner meets second-round match n's seed.
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, NULL, NULL, place.match_number, sides.side, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_league_competitions competition ON competition.id = slot.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaams'
CROSS JOIN generate_series(1, 16) AS place (match_number)
CROSS JOIN (VALUES (1), (2)) AS sides (side)
WHERE slot.key = 'ROUND_OF_64';

-- Men's second round: each seed on side 1 of its match, in bracket order; side 2 is the first round's winner.
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, grp.id, seat.seed, seat.match_number, 1, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_league_competitions competition ON competition.id = slot.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaams'
JOIN sport_league_competition_seed_groups grp ON grp.sport_league_competition_id = competition.id AND grp.code = 'NATIONAL'
CROSS JOIN (VALUES (1, 1), (16, 2), (8, 3), (9, 4), (4, 5), (13, 6), (5, 7), (12, 8), (2, 9), (15, 10), (7, 11), (10, 12), (3, 13), (14, 14), (6, 15), (11, 16)) AS seat (seed, match_number)
WHERE slot.key = 'ROUND_OF_32';

-- Women's first round: each bracket's eight matches (bracket 1's matches 1-8, by the region
-- groups' order), each seed on side 1 in bracket order (1, 8, 4, 5, 3, 6, 2, 7) and an unseeded place on side 2.
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, grp.id, seat.seed, seat.match_number + 8 * (grp.order_index - 1), 1, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_league_competitions competition ON competition.id = slot.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaaws'
JOIN sport_league_competition_seed_groups grp ON grp.sport_league_competition_id = competition.id AND grp.code IN ('REGION_1', 'REGION_2', 'REGION_3', 'REGION_4')
CROSS JOIN (VALUES (1, 1), (8, 2), (4, 3), (5, 4), (3, 5), (6, 6), (2, 7), (7, 8)) AS seat (seed, match_number)
WHERE slot.key = 'ROUND_OF_64';

INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, NULL, NULL, place.match_number, 2, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_league_competitions competition ON competition.id = slot.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaaws'
CROSS JOIN generate_series(1, 32) AS place (match_number)
WHERE slot.key = 'ROUND_OF_64';

-- Season slots already made from these definitions take their copies now, with no team, as a
-- slot made later takes them when it is made. Only real slots exist before this migration.
INSERT INTO sport_league_season_competition_slot_bracket_seats (id, sport_league_id, sport_league_competition_id, sport_league_competition_slot_id, sport_league_season_competition_slot_id, sport_league_season_id, sport_league_season_competition_id, is_test_data, definition_seat_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), season_slot.sport_league_id, seat.sport_league_competition_id, seat.sport_league_competition_slot_id, season_slot.id, season_slot.sport_league_season_id, season_slot.sport_league_season_competition_id, season_slot.is_test_data, seat.id, seat.seed_group_id, seat.seed, seat.match_number, seat.starting_side_number, now(), now()
FROM sport_league_competition_slot_bracket_seats seat
JOIN sport_league_competition_slots slot ON slot.id = seat.sport_league_competition_slot_id AND slot.key IN ('ROUND_OF_64', 'ROUND_OF_32')
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment IN ('ncaams', 'ncaaws')
JOIN sport_league_season_competition_slots season_slot ON season_slot.sport_league_competition_slot_id = slot.id AND NOT season_slot.is_test_data;
