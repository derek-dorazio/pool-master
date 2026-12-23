-- #3693 part 1: the MLS Cup playoffs' seats and play-in links, by the league's published format
-- (MLS, "Round One best-of-3 series explained", 2025, and the 2023 format announcement): in each
-- conference the 8 seed hosts the 9 seed in a one-match Wild Card, whose winner meets the 1 seed in
-- Round One; Round One pairs 1 v 8/9, 4 v 5, 3 v 6 and 2 v 7, the bracket is fixed (no reseeding),
-- the Conference Semifinals pair the 1 v 8/9 winner with the 4 v 5 winner and the 3 v 6 winner with
-- the 2 v 7 winner, and the conference champions meet in MLS Cup. A play-in into the 1 seed's place
-- can only be built from seats, so the competition is seated (architecture ruling on #3693).
-- The shape is the NBA's: the Wild Card seats its two seeds, and its winner fills Round One's seat
-- for the 8 place, which holds no team of its own. Eastern Conference matches first, by the seed
-- groups' order. Every Season slot of these definitions copies the seats and links when it is made.

-- The Wild Card: match 1 the East's, match 2 the West's; the better seed on side 1.
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, grp.id, seat.seed, seat.match_number + (grp.order_index - 1), seat.side, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_league_competitions competition ON competition.id = slot.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'mls'
JOIN sport_league_competition_seed_groups grp ON grp.sport_league_competition_id = competition.id AND grp.code IN ('EAST', 'WEST')
CROSS JOIN (VALUES (8, 1, 1), (9, 1, 2)) AS seat (seed, match_number, side)
WHERE slot.key = 'PLAY_IN';

-- Round One: matches 1-4 the East's, 5-8 the West's, in bracket order (1 v 8, 4 v 5, 3 v 6, 2 v 7).
INSERT INTO sport_league_competition_slot_bracket_seats (id, sport_league_competition_id, sport_league_competition_slot_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), slot.sport_league_competition_id, slot.id, grp.id, seat.seed, seat.match_number + 4 * (grp.order_index - 1), seat.side, now(), now()
FROM sport_league_competition_slots slot
JOIN sport_league_competitions competition ON competition.id = slot.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'mls'
JOIN sport_league_competition_seed_groups grp ON grp.sport_league_competition_id = competition.id AND grp.code IN ('EAST', 'WEST')
CROSS JOIN (VALUES (1, 1, 1), (8, 1, 2), (4, 2, 1), (5, 2, 2), (3, 3, 1), (6, 3, 2), (2, 4, 1), (7, 4, 2)) AS seat (seed, match_number, side)
WHERE slot.key = 'ROUND_OF_16';

-- Each Wild Card's winner fills its conference's Round One seat for the 8 place.
INSERT INTO sport_league_competition_play_in_links (id, sport_league_competition_id, slot_id, match_number, outcome, to_definition_seat_id, to_match_number, to_side_number, created_at, updated_at)
SELECT gen_random_uuid(), play_in.sport_league_competition_id, play_in.id, wild_card.match_number, 'WINNER', round_one.id, NULL, NULL, now(), now()
FROM sport_league_competition_slots play_in
JOIN sport_league_competitions competition ON competition.id = play_in.sport_league_competition_id AND competition.code = 'POSTSEASON'
JOIN sport_leagues league ON league.id = play_in.sport_league_id AND league.url_segment = 'mls'
JOIN sport_league_competition_slot_bracket_seats wild_card ON wild_card.sport_league_competition_slot_id = play_in.id AND wild_card.seed = 8
JOIN sport_league_competition_slots main_round ON main_round.sport_league_competition_id = competition.id AND main_round.key = 'ROUND_OF_16'
JOIN sport_league_competition_slot_bracket_seats round_one ON round_one.sport_league_competition_slot_id = main_round.id AND round_one.seed = 8 AND round_one.seed_group_id = wild_card.seed_group_id
WHERE play_in.key = 'PLAY_IN';

-- Season slots already made from these definitions take their copies now, as a slot made later
-- takes them when it is made: each seat with no team, and each Wild Card link to the same Season's
-- Round One seat. Only real slots exist before this migration; a test slot copies its own.
INSERT INTO sport_league_season_competition_slot_bracket_seats (id, sport_league_id, sport_league_competition_id, sport_league_competition_slot_id, sport_league_season_competition_slot_id, sport_league_season_id, sport_league_season_competition_id, is_test_data, definition_seat_id, seed_group_id, seed, match_number, starting_side_number, created_at, updated_at)
SELECT gen_random_uuid(), season_slot.sport_league_id, seat.sport_league_competition_id, seat.sport_league_competition_slot_id, season_slot.id, season_slot.sport_league_season_id, season_slot.sport_league_season_competition_id, season_slot.is_test_data, seat.id, seat.seed_group_id, seat.seed, seat.match_number, seat.starting_side_number, now(), now()
FROM sport_league_competition_slot_bracket_seats seat
JOIN sport_league_competition_slots slot ON slot.id = seat.sport_league_competition_slot_id AND slot.key IN ('PLAY_IN', 'ROUND_OF_16')
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'mls'
JOIN sport_league_season_competition_slots season_slot ON season_slot.sport_league_competition_slot_id = slot.id AND NOT season_slot.is_test_data;

INSERT INTO sport_league_season_competition_play_in_links (id, sport_league_season_competition_id, season_slot_id, match_number, outcome, to_season_seat_id, to_match_number, to_side_number, definition_link_id, created_at, updated_at)
SELECT gen_random_uuid(), play_in.sport_league_season_competition_id, play_in.id, link.match_number, link.outcome, target.id, NULL, NULL, link.id, now(), now()
FROM sport_league_competition_play_in_links link
JOIN sport_league_competition_slots slot ON slot.id = link.slot_id
JOIN sport_leagues league ON league.id = slot.sport_league_id AND league.url_segment = 'mls'
JOIN sport_league_season_competition_slots play_in ON play_in.sport_league_competition_slot_id = slot.id AND NOT play_in.is_test_data
JOIN sport_league_season_competition_slot_bracket_seats target ON target.definition_seat_id = link.to_definition_seat_id AND target.sport_league_season_competition_id = play_in.sport_league_season_competition_id AND NOT target.is_test_data;

-- A play-in round is no round of a bracket (#2014): its winner is picked as the seat it fills. The
-- MLS bracket templates listed the Wild Card as a round, as the NBA's no longer do; they now
-- start at Round One.
DELETE FROM contest_config_template_slots template_slot
USING contest_config_templates template, sport_league_competition_slots slot, sport_leagues league
WHERE template.id = template_slot.template_id
  AND template.contest_type = 'BRACKET'
  AND slot.id = template_slot.sport_league_competition_slot_id
  AND slot.slot_kind = 'PLAY_IN'
  AND league.id = slot.sport_league_id
  AND league.url_segment = 'mls';
