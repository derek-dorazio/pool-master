-- #2165: NCAA men's football's regular season, played as the NFL's is: a WEEK slot for each
-- regular-season week on the league's REGULAR competition, a Season slot for each in the current
-- and every later Season, and weekly pick'em (straight up, confidence, against the spread) and
-- survivor templates over them (Derek, 2026-11-26). No squares on a regular-season week.
--
-- Weeks are placed by BALLDONTLIE's own week number, which runs on across the whole season and
-- names no season type (SEASON_PLACE with WHOLE_SEASON, #2165 part 1). Its 2025 games have rivalry
-- week as week 14 (29 November), the conference title games in week 15, and Army–Navy in week 16
-- with the first bowls, so the regular season's slots are weeks 1 to 14. Week 15 on maps no week:
-- those games go on to the confirmed conference championship and bowl slots and the CFP's date
-- windows, as today. Army–Navy is reported unplaced (decided by feed fit). Not yet proven against
-- a full real season response (the free key answers 401 for college games): a week-0 opener is
-- taken as folded into week 1, as ESPN numbers 2025. Check on the paid plan; a migration fixes it.
--
-- The pick'ems play only the games with a team in that week's poll top 25 (rankedTopN 25), which a
-- commissioner may change or clear; against the spread is seeded off until a feed sends spreads
-- (#2360). None is the league's default: the bowls pick'em and the playoff survivor stay first.

-- The regular season is synced now.
UPDATE sport_league_phases SET is_synced = true, updated_at = now()
WHERE phase = 'REGULAR' AND sport_league_id = (SELECT id FROM sport_leagues WHERE url_segment = 'ncaamf');

-- Each Season begins with its regular season, so its weeks' games fall inside it.
UPDATE sport_league_seasons SET starts_at = make_timestamptz(championship_year, 8, 1, 0, 0, 0, 'UTC'), updated_at = now()
WHERE sport_league_id = (SELECT id FROM sport_leagues WHERE url_segment = 'ncaamf');

CREATE TEMP TABLE ncaamf_weeks ON COMMIT DROP AS
SELECT gen_random_uuid() AS slot_id, competition.sport_league_id, competition.id AS competition_id, week
FROM sport_league_competitions competition
JOIN sport_leagues league ON league.id = competition.sport_league_id AND league.url_segment = 'ncaamf'
CROSS JOIN generate_series(1, 14) AS week
WHERE competition.code = 'REGULAR';

INSERT INTO sport_league_competition_slots (id, sport_league_id, sport_league_competition_id, key, slot_kind, week_number, name, awards_trophy, squares_eligible, is_neutral_site, series_format, series_games, pairing, match_format, can_end_tied, period_unit, period_count, created_at, updated_at)
SELECT slot_id, sport_league_id, competition_id, 'WEEK_' || week, 'WEEK', week, NULL, false, false, false, 'SINGLE_GAME', 1, 'FIXED', 'HEAD_TO_HEAD', false, 'QUARTER', 4, now(), now()
FROM ncaamf_weeks;

INSERT INTO sport_league_competition_slot_provider_mappings (id, sport_league_id, sport_league_competition_slot_id, sport_league_provider_mapping_id, match_type, provider_value, provider_season_type, provider_place, created_at, updated_at)
SELECT gen_random_uuid(), weeks.sport_league_id, weeks.slot_id, mapping.id, 'SEASON_PLACE', NULL, 'WHOLE_SEASON', weeks.week, now(), now()
FROM ncaamf_weeks weeks
JOIN sport_league_provider_mappings mapping ON mapping.sport_league_id = weeks.sport_league_id
JOIN provider_leagues provider_league ON provider_league.id = mapping.provider_league_id AND provider_league.code = 'ncaaf'
JOIN providers provider ON provider.id = provider_league.provider_id AND provider.code = 'BALLDONTLIE';

-- The current and every later Season get their weeks; a past Season keeps none.
INSERT INTO sport_league_season_competition_slots (id, sport_league_id, sport_league_season_id, sport_league_season_competition_id, sport_league_competition_slot_id, status, series_format, series_games, pairing, is_test_data, created_at, updated_at)
SELECT gen_random_uuid(), weeks.sport_league_id, season.id, season_competition.id, weeks.slot_id, 'SCHEDULED', 'SINGLE_GAME', 1, 'FIXED', false, now(), now()
FROM ncaamf_weeks weeks
JOIN sport_leagues league ON league.id = weeks.sport_league_id
JOIN sport_league_seasons current_season ON current_season.id = league.current_season_id
JOIN sport_league_seasons season ON season.sport_league_id = league.id AND season.championship_year >= current_season.championship_year
JOIN sport_league_season_competitions season_competition ON season_competition.sport_league_season_id = season.id AND season_competition.sport_league_competition_id = weeks.competition_id;

-- The weekly templates, each copied from its NFL twin's scoring, tiebreaker and rules, with the
-- poll's top 25 on the pick'ems.
CREATE TEMP TABLE ncaamf_weekly ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS template_id,
  gen_random_uuid() AS scoring_id,
  gen_random_uuid() AS rules_id,
  league.id AS sport_league_id,
  twin.id AS twin_id,
  twin.scoring_configuration_id AS twin_scoring_id,
  twin.rules_configuration_id AS twin_rules_id,
  twin.contest_type,
  twin.coverage_mode,
  twin.active,
  twin.max_entries_per_squad,
  shape.template_key,
  shape.name,
  shape.description,
  shape.sort_order
FROM (VALUES
  ('nfl-pick-em-straight-up', 'ncaamf-pick-em-straight-up', 'Pick’em: Top 25 games, straight up', 'Pick the winner of every game with a team in that week’s Top 25 poll. Each right pick scores a point.', 21),
  ('nfl-pick-em-confidence', 'ncaamf-pick-em-confidence', 'Pick’em: Top 25 games, confidence points', 'Pick the winner of every game with a team in that week’s Top 25 poll, then rank your picks by confidence. A right pick scores the value you gave it.', 22),
  ('nfl-pick-em-against-the-spread', 'ncaamf-pick-em-against-the-spread', 'Pick’em: Top 25 games, against the spread', 'Pick the team that covers the spread in every game with a team in that week’s Top 25 poll. A pick that covers scores a point; a push scores nothing.', 23),
  ('nfl-survivor', 'ncaamf-survivor', 'Survivor: 1 team a week, each team once', 'Pick one team to win each week, never the same team twice. A loss puts the entry out; the last ones standing win.', 24)
) AS shape (twin_key, template_key, name, description, sort_order)
JOIN contest_config_templates twin ON twin.template_key = shape.twin_key
JOIN sport_leagues nfl ON nfl.id = twin.sport_league_id AND nfl.url_segment = 'nfl'
JOIN sport_leagues league ON league.url_segment = 'ncaamf';

INSERT INTO contest_scoring_configurations (id, scoring_definition, created_at, updated_at)
SELECT weekly.scoring_id, twin.scoring_definition, now(), now()
FROM ncaamf_weekly weekly JOIN contest_scoring_configurations twin ON twin.id = weekly.twin_scoring_id;

INSERT INTO contest_scoring_game_points (configuration_id, scoring_definition, points_per_win, round_multiplier, upset_bonus_per_seed, pick_basis, created_at, updated_at)
SELECT weekly.scoring_id, twin.scoring_definition, twin.points_per_win, twin.round_multiplier, twin.upset_bonus_per_seed, twin.pick_basis, now(), now()
FROM ncaamf_weekly weekly JOIN contest_scoring_game_points twin ON twin.configuration_id = weekly.twin_scoring_id;

INSERT INTO contest_scoring_tiebreakers (configuration_id, kind, min, max, created_at, updated_at)
SELECT weekly.scoring_id, twin.kind, twin.min, twin.max, now(), now()
FROM ncaamf_weekly weekly JOIN contest_scoring_tiebreakers twin ON twin.configuration_id = weekly.twin_scoring_id;

INSERT INTO contest_rules_configurations (id, contest_type, created_at, updated_at)
SELECT rules_id, contest_type, now(), now() FROM ncaamf_weekly;

INSERT INTO contest_rules_pick_ems (configuration_id, contest_type, mode, ranked_top_n, created_at, updated_at)
SELECT weekly.rules_id, twin.contest_type, twin.mode, 25, now(), now()
FROM ncaamf_weekly weekly JOIN contest_rules_pick_ems twin ON twin.configuration_id = weekly.twin_rules_id;

INSERT INTO contest_rules_survivors (configuration_id, contest_type, lives, team_reuse, created_at, updated_at)
SELECT weekly.rules_id, twin.contest_type, twin.lives, twin.team_reuse, now(), now()
FROM ncaamf_weekly weekly JOIN contest_rules_survivors twin ON twin.configuration_id = weekly.twin_rules_id;

INSERT INTO contest_config_templates (id, sport_league_id, contest_type, template_key, name, description, sort_order, is_default, active, coverage_mode, scoring_configuration_id, counts_in_cups, created_at, updated_at, max_entries_per_squad, rules_configuration_id)
SELECT template_id, sport_league_id, contest_type, template_key, name, description, sort_order, false, active, coverage_mode, scoring_id, false, now(), now(), max_entries_per_squad, rules_id
FROM ncaamf_weekly;

-- Every weekly template covers every regular-season week.
INSERT INTO contest_config_template_slots (id, sport_league_id, template_id, sport_league_competition_slot_id, created_at)
SELECT gen_random_uuid(), weekly.sport_league_id, weekly.template_id, weeks.slot_id, now()
FROM ncaamf_weekly weekly
JOIN ncaamf_weeks weeks ON weeks.sport_league_id = weekly.sport_league_id;
