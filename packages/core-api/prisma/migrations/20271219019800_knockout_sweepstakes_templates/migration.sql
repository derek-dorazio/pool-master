-- #2971 slice C: the knockout-only sweepstakes. The four tournaments whose group stage is its own
-- REGULAR competition (slice B) each take two random-draw templates on their knockout: every slot
-- of the POSTSEASON competition, ALL_LISTED. The draw deals one team to each entry from the teams
-- holding the knockout's seats, once they are known (a random draw on a seated event deals only its
-- seated teams), and the contest locks with its first covered slot, the knockout's first round.
--
-- Scoring is today's KNOCKOUT_ROUND_POINTS: the doubling template scores a first-round win 1 point,
-- doubling each round; the straight-up template scores 1 point a win in every round. Slice B
-- removed these leagues' earlier random-draw templates, which covered the group matchdays too, so
-- the keys are free again.

CREATE TEMP TABLE knockout_sweepstakes ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS template_id,
  gen_random_uuid() AS scoring_id,
  gen_random_uuid() AS rules_id,
  league.id AS sport_league_id,
  competition.id AS competition_id,
  shape.url_segment || '-random-draw-' || shape.kind AS template_key,
  shape.name,
  shape.description,
  shape.sort_order,
  shape.is_default,
  shape.round_multiplier
FROM (VALUES
  ('world-cup', 'doubling', 'Sweepstakes: 1 team each, doubling points', 'The knockout sweepstake: once the 32 knockout teams are set, the draw deals each entry one of them at random. A win scores 1 point in the Round of 32, doubling each round to 16 in the final.', 4, true, 2),
  ('world-cup', 'straight-up', 'Sweepstakes: 1 team each, 1 point a win', 'The knockout sweepstake: once the 32 knockout teams are set, the draw deals each entry one of them at random. A win scores 1 point in every round.', 3, false, 1),
  ('womens-world-cup', 'doubling', 'Sweepstakes: 1 team each, doubling points', 'The knockout sweepstake: once the 16 knockout teams are set, the draw deals each entry one of them at random. A win scores 1 point in the Round of 16, doubling each round to 8 in the final.', 4, true, 2),
  ('womens-world-cup', 'straight-up', 'Sweepstakes: 1 team each, 1 point a win', 'The knockout sweepstake: once the 16 knockout teams are set, the draw deals each entry one of them at random. A win scores 1 point in every round.', 3, false, 1),
  ('euro', 'doubling', 'Sweepstakes: 1 team each, doubling points', 'The knockout sweepstake: once the 16 knockout teams are set, the draw deals each entry one of them at random. A win scores 1 point in the Round of 16, doubling each round to 8 in the final.', 4, true, 2),
  ('euro', 'straight-up', 'Sweepstakes: 1 team each, 1 point a win', 'The knockout sweepstake: once the 16 knockout teams are set, the draw deals each entry one of them at random. A win scores 1 point in every round.', 3, false, 1),
  ('copa-america', 'doubling', 'Sweepstakes: 1 team each, doubling points', 'The knockout sweepstake: once the 8 quarter-finalists are set, the draw deals each entry one of them at random. A win scores 1 point in the quarter-finals, 2 in the semi-finals and 4 in the final.', 2, true, 2),
  ('copa-america', 'straight-up', 'Sweepstakes: 1 team each, 1 point a win', 'The knockout sweepstake: once the 8 quarter-finalists are set, the draw deals each entry one of them at random. A win scores 1 point in every round.', 1, false, 1)
) AS shape (url_segment, kind, name, description, sort_order, is_default, round_multiplier)
JOIN sport_leagues league ON league.url_segment = shape.url_segment
JOIN sport_league_competitions competition ON competition.sport_league_id = league.id AND competition.code = 'POSTSEASON';

INSERT INTO contest_scoring_configurations (id, created_at, updated_at, scoring_definition)
SELECT scoring_id, now(), now(), 'KNOCKOUT_ROUND_POINTS' FROM knockout_sweepstakes;

INSERT INTO contest_scoring_game_points (configuration_id, scoring_definition, points_per_win, round_multiplier, upset_bonus_per_seed, created_at, updated_at, pick_basis)
SELECT scoring_id, 'KNOCKOUT_ROUND_POINTS', 1, round_multiplier, 0, now(), now(), 'STRAIGHT_UP' FROM knockout_sweepstakes;

INSERT INTO contest_rules_configurations (id, contest_type, created_at, updated_at)
SELECT rules_id, 'RANDOM_DRAW', now(), now() FROM knockout_sweepstakes;

INSERT INTO contest_rules_random_draws (configuration_id, contest_type, picks_per_entry, counted_scores, created_at, updated_at)
SELECT rules_id, 'RANDOM_DRAW', 1, 1, now(), now() FROM knockout_sweepstakes;

INSERT INTO contest_config_templates (id, sport_league_id, contest_type, template_key, name, description, sort_order, is_default, active, coverage_mode, scoring_configuration_id, counts_in_cups, created_at, updated_at, max_entries_per_squad, rules_configuration_id)
SELECT template_id, sport_league_id, 'RANDOM_DRAW', template_key, name, description, sort_order, is_default, true, 'ALL_LISTED', scoring_id, false, now(), now(), 1, rules_id FROM knockout_sweepstakes;

-- Every slot of the knockout competition (slice B moved the group matchdays to REGULAR).
INSERT INTO contest_config_template_slots (id, sport_league_id, template_id, sport_league_competition_slot_id, created_at)
SELECT gen_random_uuid(), sweep.sport_league_id, sweep.template_id, slot.id, now()
FROM knockout_sweepstakes sweep
JOIN sport_league_competition_slots slot ON slot.sport_league_competition_id = sweep.competition_id;
