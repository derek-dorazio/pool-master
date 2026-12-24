-- #3857: MLS gets the Premier League's regular-season contests on its 34 matchweeks (the owner,
-- 2026-12-24): a matchweek pick'em, straight up and confidence, and a Last Man Standing survivor.
-- No survivor runs into the playoffs; the league's playoff templates stay as they are.

-- A synced league's one-event competition names the event its sync makes (#2442): the playoffs
-- take the name the league's test data already gives them.
UPDATE sport_league_competitions competition
SET name = 'MLS Cup Playoffs', updated_at = now()
FROM sport_leagues league
WHERE league.id = competition.sport_league_id AND league.url_segment = 'mls' AND competition.code = 'POSTSEASON';

-- The three regular-season templates, each the Premier League's of the same kind with MLS's key
-- and words. They lead the league's list, as the regular season comes first in its Season.
CREATE TEMP TABLE mls_regular_season_templates ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS template_id,
  gen_random_uuid() AS scoring_id,
  gen_random_uuid() AS rules_id,
  league.id AS sport_league_id,
  source.id AS source_template_id,
  source.scoring_configuration_id AS source_scoring_id,
  source.rules_configuration_id AS source_rules_id,
  shape.template_key,
  shape.description,
  shape.sort_order,
  shape.is_default
FROM (VALUES
  ('premier-league-pick-em-straight-up', 'mls-pick-em-straight-up', 'Pick the winner of every match each week. Each right pick scores a point.', 1, true),
  ('premier-league-pick-em-confidence', 'mls-pick-em-confidence', 'Pick the winner of every match each week, then rank your picks by confidence. A right pick scores the value you gave it.', 2, false),
  -- The league's default survivor stays its playoff one (one default per league and contest type).
  ('premier-league-survivor', 'mls-survivor', 'Pick one team to win each week of the regular season, never the same team twice until you have picked every club. A loss or a draw puts the entry out; the last ones standing win.', 3, false)
) AS shape (source_key, template_key, description, sort_order, is_default)
JOIN contest_config_templates source ON source.template_key = shape.source_key
JOIN sport_leagues source_league ON source_league.id = source.sport_league_id AND source_league.url_segment = 'epl'
JOIN sport_leagues league ON league.url_segment = 'mls';

UPDATE contest_config_templates template
SET sort_order = template.sort_order + 3, updated_at = now()
FROM sport_leagues league
WHERE league.id = template.sport_league_id AND league.url_segment = 'mls';

INSERT INTO contest_scoring_configurations (id, scoring_definition, created_at, updated_at)
SELECT new.scoring_id, source.scoring_definition, now(), now()
FROM mls_regular_season_templates new
JOIN contest_scoring_configurations source ON source.id = new.source_scoring_id;

INSERT INTO contest_scoring_game_points (configuration_id, scoring_definition, points_per_win, round_multiplier, upset_bonus_per_seed, pick_basis, non_knockout_points_per_win, created_at, updated_at)
SELECT new.scoring_id, source.scoring_definition, source.points_per_win, source.round_multiplier, source.upset_bonus_per_seed, source.pick_basis, source.non_knockout_points_per_win, now(), now()
FROM mls_regular_season_templates new
JOIN contest_scoring_game_points source ON source.configuration_id = new.source_scoring_id;

INSERT INTO contest_scoring_tiebreakers (configuration_id, kind, min, max, created_at, updated_at)
SELECT new.scoring_id, source.kind, source.min, source.max, now(), now()
FROM mls_regular_season_templates new
JOIN contest_scoring_tiebreakers source ON source.configuration_id = new.source_scoring_id;

INSERT INTO contest_rules_configurations (id, contest_type, created_at, updated_at)
SELECT new.rules_id, source.contest_type, now(), now()
FROM mls_regular_season_templates new
JOIN contest_rules_configurations source ON source.id = new.source_rules_id;

INSERT INTO contest_rules_pick_ems (configuration_id, contest_type, mode, ranked_top_n, created_at, updated_at)
SELECT new.rules_id, source.contest_type, source.mode, source.ranked_top_n, now(), now()
FROM mls_regular_season_templates new
JOIN contest_rules_pick_ems source ON source.configuration_id = new.source_rules_id;

INSERT INTO contest_rules_survivors (configuration_id, contest_type, lives, team_reuse, created_at, updated_at)
SELECT new.rules_id, source.contest_type, source.lives, source.team_reuse, now(), now()
FROM mls_regular_season_templates new
JOIN contest_rules_survivors source ON source.configuration_id = new.source_rules_id;

INSERT INTO contest_config_templates (id, sport_league_id, contest_type, template_key, name, description, sort_order, is_default, active, coverage_mode, scoring_configuration_id, counts_in_cups, max_entries_per_squad, rules_configuration_id, created_at, updated_at)
SELECT new.template_id, new.sport_league_id, source.contest_type, new.template_key, source.name, new.description, new.sort_order, new.is_default, true, source.coverage_mode, new.scoring_id, source.counts_in_cups, source.max_entries_per_squad, new.rules_id, now(), now()
FROM mls_regular_season_templates new
JOIN contest_config_templates source ON source.id = new.source_template_id;

-- Every matchweek of the regular season, and no postseason slot.
INSERT INTO contest_config_template_slots (id, sport_league_id, template_id, sport_league_competition_slot_id, created_at)
SELECT gen_random_uuid(), new.sport_league_id, new.template_id, slot.id, now()
FROM mls_regular_season_templates new
JOIN sport_league_competitions competition ON competition.sport_league_id = new.sport_league_id AND competition.code = 'REGULAR'
JOIN sport_league_competition_slots slot ON slot.sport_league_competition_id = competition.id AND slot.slot_kind = 'WEEK';
