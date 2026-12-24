-- #2971 slice E: whole-Season survivor and pick'em, and playoff pick'em (the owner, 2026-12-24).
--
-- The four tournaments whose group stage is its own REGULAR competition (slice B) each take a
-- full-tournament survivor and a full-tournament pick'em straight up. Each covers the whole Season
-- (SEASON coverage, #2971 slice D): every group matchday and every knockout round is a week,
-- whichever competition holds it. A survivor lists every slot but the third-place play-off, which
-- only the two beaten semifinalists play; a pick'em lists every slot, the third-place play-off
-- included, as every match is picked.
--
-- The NFL and the College Football Playoff each take a playoff pick'em, straight up and confidence:
-- every game of each playoff round, a round a week, covering the playoff from a starting round on
-- (FROM_SLOT), as each league's playoff survivor does.
--
-- None becomes a default: each league's default survivor and pick'em stay as they are. Each new
-- template takes copies of the rules and scoring of a template of the same kind (the league's
-- knockout survivor, its matchday or weekly pick'em), so it plays by the same rules over its slots.

CREATE TEMP TABLE new_templates ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS template_id,
  gen_random_uuid() AS scoring_id,
  gen_random_uuid() AS rules_id,
  league.id AS sport_league_id,
  source.id AS source_template_id,
  source.contest_type,
  source.scoring_configuration_id AS source_scoring_id,
  source.rules_configuration_id AS source_rules_id,
  source.max_entries_per_squad,
  shape.template_key,
  shape.name,
  shape.description,
  shape.coverage_mode::"PrismaTemplateCoverageMode" AS coverage_mode,
  shape.competition_codes,
  shape.lists_third_place,
  shape.place,
  (SELECT max(other.sort_order) FROM contest_config_templates other WHERE other.sport_league_id = league.id) AS last_sort_order
FROM (VALUES
  ('world-cup', 'world-cup', 'world-cup-knockout-survivor', 'world-cup-full-tournament-survivor', 'Survivor, full tournament: 1 team a round, each team once', 'Pick one team to win on each group matchday and in each knockout round, never the same team twice. A draw or a loss puts the entry out; the last ones standing win.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], false, 1),
  ('world-cup', 'world-cup', 'world-cup-matchday-pick-em-straight-up', 'world-cup-full-tournament-pick-em-straight-up', 'Pick’em, full tournament: every match, straight up', 'Pick the winner of every match of the tournament, matchday by matchday and round by round. Each right pick scores a point.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], true, 2),
  ('womens-world-cup', 'womens-world-cup', 'womens-world-cup-knockout-survivor', 'womens-world-cup-full-tournament-survivor', 'Survivor, full tournament: 1 team a round, each team once', 'Pick one team to win on each group matchday and in each knockout round, never the same team twice. A draw or a loss puts the entry out; the last ones standing win.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], false, 1),
  ('womens-world-cup', 'womens-world-cup', 'womens-world-cup-matchday-pick-em-straight-up', 'womens-world-cup-full-tournament-pick-em-straight-up', 'Pick’em, full tournament: every match, straight up', 'Pick the winner of every match of the tournament, matchday by matchday and round by round. Each right pick scores a point.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], true, 2),
  ('euro', 'euro', 'euro-knockout-survivor', 'euro-full-tournament-survivor', 'Survivor, full tournament: 1 team a round, each team once', 'Pick one team to win on each group matchday and in each knockout round, never the same team twice. A draw or a loss puts the entry out; the last ones standing win.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], false, 1),
  ('euro', 'euro', 'euro-matchday-pick-em-straight-up', 'euro-full-tournament-pick-em-straight-up', 'Pick’em, full tournament: every match, straight up', 'Pick the winner of every match of the tournament, matchday by matchday and round by round. Each right pick scores a point.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], true, 2),
  ('copa-america', 'copa-america', 'copa-america-knockout-survivor', 'copa-america-full-tournament-survivor', 'Survivor, full tournament: 1 team a round, each team once', 'Pick one team to win on each group matchday and in each knockout round, never the same team twice. A draw or a loss puts the entry out; the last ones standing win.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], false, 1),
  ('copa-america', 'copa-america', 'copa-america-matchday-pick-em-straight-up', 'copa-america-full-tournament-pick-em-straight-up', 'Pick’em, full tournament: every match, straight up', 'Pick the winner of every match of the tournament, matchday by matchday and round by round. Each right pick scores a point.', 'SEASON', ARRAY['REGULAR', 'POSTSEASON'], true, 2),
  ('nfl', 'nfl', 'nfl-pick-em-straight-up', 'nfl-playoff-pick-em-straight-up', 'Pick’em, playoffs: every game, straight up', 'Pick the winner of every playoff game, round by round. Each right pick scores a point.', 'FROM_SLOT', ARRAY['POSTSEASON'], true, 1),
  ('nfl', 'nfl', 'nfl-pick-em-confidence', 'nfl-playoff-pick-em-confidence', 'Pick’em, playoffs: every game, confidence points', 'Pick the winner of every playoff game, round by round, then rank each round''s picks by confidence. A right pick scores the value you gave it.', 'FROM_SLOT', ARRAY['POSTSEASON'], true, 2),
  ('ncaamf', 'ncaamf', 'bowls-pick-em-straight-up', 'cfp-pick-em-straight-up', 'Pick’em, playoffs: every game, straight up', 'Pick the winner of every College Football Playoff game, round by round. Each right pick scores a point.', 'FROM_SLOT', ARRAY['CFP'], true, 1),
  ('ncaamf', 'nfl', 'nfl-pick-em-confidence', 'cfp-pick-em-confidence', 'Pick’em, playoffs: every game, confidence points', 'Pick the winner of every College Football Playoff game, round by round, then rank each round''s picks by confidence. A right pick scores the value you gave it.', 'FROM_SLOT', ARRAY['CFP'], true, 2)
) AS shape (url_segment, source_url_segment, source_key, template_key, name, description, coverage_mode, competition_codes, lists_third_place, place)
JOIN sport_leagues league ON league.url_segment = shape.url_segment
JOIN sport_leagues source_league ON source_league.url_segment = shape.source_url_segment
JOIN contest_config_templates source ON source.sport_league_id = source_league.id AND source.template_key = shape.source_key;

INSERT INTO contest_scoring_configurations (id, scoring_definition, created_at, updated_at)
SELECT template.scoring_id, scoring.scoring_definition, now(), now()
FROM new_templates template
JOIN contest_scoring_configurations scoring ON scoring.id = template.source_scoring_id;

INSERT INTO contest_scoring_game_points (configuration_id, scoring_definition, points_per_win, round_multiplier, upset_bonus_per_seed, pick_basis, non_knockout_points_per_win, created_at, updated_at)
SELECT template.scoring_id, points.scoring_definition, points.points_per_win, points.round_multiplier, points.upset_bonus_per_seed, points.pick_basis, points.non_knockout_points_per_win, now(), now()
FROM new_templates template
JOIN contest_scoring_game_points points ON points.configuration_id = template.source_scoring_id;

INSERT INTO contest_scoring_tiebreakers (configuration_id, kind, min, max, created_at, updated_at)
SELECT template.scoring_id, tiebreaker.kind, tiebreaker.min, tiebreaker.max, now(), now()
FROM new_templates template
JOIN contest_scoring_tiebreakers tiebreaker ON tiebreaker.configuration_id = template.source_scoring_id;

INSERT INTO contest_rules_configurations (id, contest_type, created_at, updated_at)
SELECT rules_id, contest_type, now(), now() FROM new_templates;

INSERT INTO contest_rules_survivors (configuration_id, contest_type, lives, team_reuse, created_at, updated_at)
SELECT template.rules_id, survivor.contest_type, survivor.lives, survivor.team_reuse, now(), now()
FROM new_templates template
JOIN contest_rules_survivors survivor ON survivor.configuration_id = template.source_rules_id;

INSERT INTO contest_rules_pick_ems (configuration_id, contest_type, mode, ranked_top_n, created_at, updated_at)
SELECT template.rules_id, pick_em.contest_type, pick_em.mode, pick_em.ranked_top_n, now(), now()
FROM new_templates template
JOIN contest_rules_pick_ems pick_em ON pick_em.configuration_id = template.source_rules_id;

INSERT INTO contest_config_templates (id, sport_league_id, contest_type, template_key, name, description, sort_order, is_default, active, coverage_mode, scoring_configuration_id, counts_in_cups, created_at, updated_at, max_entries_per_squad, rules_configuration_id)
SELECT template_id, sport_league_id, contest_type, template_key, name, description, last_sort_order + place, false, true, coverage_mode, scoring_id, false, now(), now(), max_entries_per_squad, rules_id
FROM new_templates;

-- Every slot of the template's competitions, the third-place play-off only where it lists it.
INSERT INTO contest_config_template_slots (id, sport_league_id, template_id, sport_league_competition_slot_id, created_at)
SELECT gen_random_uuid(), template.sport_league_id, template.template_id, slot.id, now()
FROM new_templates template
JOIN sport_league_competitions competition ON competition.sport_league_id = template.sport_league_id AND competition.code = ANY (template.competition_codes)
JOIN sport_league_competition_slots slot ON slot.sport_league_competition_id = competition.id
WHERE template.lists_third_place OR slot.slot_kind <> 'THIRD_PLACE';
