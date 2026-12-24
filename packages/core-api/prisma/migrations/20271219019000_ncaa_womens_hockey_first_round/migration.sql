-- #3695: the NCAA Division I women's ice hockey tournament's first round and seats, by its
-- published format. The field is 11 teams. The selection committee seeds five: seeds 1 to 4 host a
-- quarterfinal on campus, and seed 5 has a bye and plays seed 4 whatever the conferences. The six
-- other teams are unseeded. The committee pairs them in three first-round games, played at the
-- campuses of seeds 1 to 3, whose winners meet seeds 1, 3 and 2 in the quarterfinals. The bracket is
-- fixed: the 1 v first-round winner and 4 v 5 quarterfinals meet in one semifinal, the 3 and 2
-- quarterfinals in the other, and their winners in the final.
--
-- So every place is fixed by the format, and the competition is seated (architecture rulings on
-- #3693 and #3695). The first round is a PLAY_IN slot, as three games feeding four quarterfinals
-- cannot be a round of the chain: its six seats are unseeded play-in seats, whose teams each
-- Season's bracket names, and each match's winner fills the quarterfinal's unseeded seat its link
-- names. A team from the first round has no seed (playInSeedOf reads the seat it fills, which has none).
--
-- Sources: the NCAA Division I Competition Oversight Committee's expanded bracket format
-- (ncaa.org, 2021-11-23) and the 2026 bracket as published (Wikipedia's 2026 NCAA Division I
-- women's ice hockey tournament page; ESPN's women's college hockey scoreboard).

-- The league-wide seed group: a seed is a national seed.
INSERT INTO sport_league_competition_seed_groups (id, sport_league_id, sport_league_competition_id, code, name, description, order_index, conference_id, named_per_season, created_at, updated_at)
SELECT gen_random_uuid(), competition.sport_league_id, competition.id, 'NATIONAL', 'National seeds',
  'The tournament''s five seeds, placed by the selection committee: seeds 1 to 4 host a quarterfinal, and seed 5 plays seed 4.',
  1, NULL, false, now(), now()
FROM sport_league_competitions competition
JOIN sport_leagues league ON league.id = competition.sport_league_id AND league.url_segment = 'ncaawh'
WHERE competition.code = 'POSTSEASON';

-- The first round: three single games at the hosts' rinks, played as the quarterfinals are.
INSERT INTO sport_league_competition_slots (id, sport_league_id, sport_league_competition_id, key, slot_kind, week_number, name, awards_trophy, squares_eligible, is_neutral_site, series_format, series_games, pairing, match_format, can_end_tied, period_unit, period_count, created_at, updated_at)
SELECT gen_random_uuid(), quarterfinal.sport_league_id, quarterfinal.sport_league_competition_id, 'PLAY_IN', 'PLAY_IN', NULL, 'First Round', false, false, false,
  quarterfinal.series_format, quarterfinal.series_games, quarterfinal.pairing, quarterfinal.match_format, quarterfinal.can_end_tied, quarterfinal.period_unit, quarterfinal.period_count, now(), now()
FROM sport_league_competition_slots quarterfinal
JOIN sport_league_competitions competition ON competition.id = quarterfinal.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = quarterfinal.sport_league_id AND league.url_segment = 'ncaawh'
WHERE quarterfinal.key = 'QUARTERFINAL';

-- The first round's seats: three matches of two unseeded play-in places.
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, NULL, NULL, place.match_number, sides.side, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaawh'
CROSS JOIN generate_series(1, 3) AS place (match_number)
CROSS JOIN (VALUES (1), (2)) AS sides (side)
WHERE slot.key = 'PLAY_IN';

-- The quarterfinals in bracket order: 1 v a first-round winner, 4 v 5, 3 v a first-round winner,
-- 2 v a first-round winner. Each seed on side 1; a first-round winner's side is an unseeded seat.
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, CASE WHEN seat.seed IS NULL THEN NULL ELSE grp.id END, seat.seed, seat.match_number, seat.side, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaawh'
JOIN sport_league_competition_seed_groups grp ON grp.sport_league_competition_id = slot.sport_league_competition_id AND grp.code = 'NATIONAL'
CROSS JOIN (VALUES (1, 1, 1), (NULL, 1, 2), (4, 2, 1), (5, 2, 2), (3, 3, 1), (NULL, 3, 2), (2, 4, 1), (NULL, 4, 2)) AS seat (seed, match_number, side)
WHERE slot.key = 'QUARTERFINAL';

-- First-round match 1's winner meets seed 1, match 2's seed 3, and match 3's seed 2.
INSERT INTO sport_league_competition_play_in_links (id, sport_league_competition_id, slot_id, match_number, outcome, to_definition_seat_id, to_match_number, to_side_number, created_at, updated_at)
SELECT gen_random_uuid(), play_in.sport_league_competition_id, play_in.id, link.from_match, 'WINNER', target.id, NULL, NULL, now(), now()
FROM sport_league_competition_slots play_in
JOIN sport_leagues league ON league.id = play_in.sport_league_id AND league.url_segment = 'ncaawh'
JOIN sport_league_competition_slots quarterfinal ON quarterfinal.sport_league_competition_id = play_in.sport_league_competition_id AND quarterfinal.key = 'QUARTERFINAL'
CROSS JOIN (VALUES (1, 1), (2, 3), (3, 4)) AS link (from_match, to_match)
JOIN sport_league_competition_slot_bracket_seats target ON target.sport_league_competition_slot_id = quarterfinal.id AND target.match_number = link.to_match AND target.starting_side_number = 2
WHERE play_in.key = 'PLAY_IN';

-- Each Season already made gets the first round's Season slot, as a Season made later gets one
-- from the definition when it is made (seasonSlotFromDefinition).
INSERT INTO sport_league_season_competition_slots (id, sport_league_id, sport_league_season_id, sport_league_season_competition_id, sport_league_competition_slot_id, status, series_format, series_games, pairing, is_test_data, label, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_id, season_competition.sport_league_season_id, season_competition.id, slot.id, 'SCHEDULED', slot.series_format, slot.series_games, slot.pairing, false, NULL, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaawh'
JOIN sport_league_season_competitions season_competition ON season_competition.sport_league_competition_id = slot.sport_league_competition_id
WHERE slot.key = 'PLAY_IN';

-- Season slots of these definitions take their copies now, as a slot made later takes them when
-- it is made: each seat with no team, and each first-round link to the same Season's quarterfinal
-- seat. Only real slots exist before this migration; a test slot copies its own.
INSERT INTO sport_league_season_competition_slot_bracket_seats (id, sport_league_id, sport_league_competition_id, sport_league_competition_slot_id, sport_league_season_competition_slot_id, sport_league_season_id, sport_league_season_competition_id, is_test_data, definition_seat_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), season_slot.sport_league_id, seat.sport_league_competition_id, seat.sport_league_competition_slot_id, season_slot.id, season_slot.sport_league_season_id, season_slot.sport_league_season_competition_id, season_slot.is_test_data, seat.id, seat.seed_group_id, seat.seed, seat.match_number, seat.starting_side_number, now(), now()
FROM sport_league_competition_slot_bracket_seats seat
JOIN sport_league_competition_slots slot ON slot.id = seat.sport_league_competition_slot_id AND slot.key IN ('PLAY_IN', 'QUARTERFINAL')
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaawh'
JOIN sport_league_season_competition_slots season_slot ON season_slot.sport_league_competition_slot_id = slot.id AND NOT season_slot.is_test_data;

INSERT INTO sport_league_season_competition_play_in_links (id, sport_league_season_competition_id, season_slot_id, match_number, outcome, to_season_seat_id, to_match_number, to_side_number, definition_link_id, created_at, updated_at)
SELECT gen_random_uuid(), play_in.sport_league_season_competition_id, play_in.id, link.match_number, link.outcome, target.id, NULL, NULL, link.id, now(), now()
FROM sport_league_competition_play_in_links link
JOIN sport_league_competition_slots slot ON slot.id = link.slot_id
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'ncaawh'
JOIN sport_league_season_competition_slots play_in ON play_in.sport_league_competition_slot_id = slot.id AND NOT play_in.is_test_data
JOIN sport_league_season_competition_slot_bracket_seats target ON target.definition_seat_id = link.to_definition_seat_id AND target.sport_league_season_competition_id = play_in.sport_league_season_competition_id AND NOT target.is_test_data;
