-- #2971 slice D: the full-tournament sweepstakes. The four tournaments whose group stage is its
-- own REGULAR competition (slice B) each take two random-draw templates covering the whole Season
-- (SEASON coverage, added by the migration before this one): every group matchday and every
-- knockout round. The draw deals one of the Season's teams to each entry before the first group
-- match, and the team scores in every covered slot until it is out.
--
-- Scoring is KNOCKOUT_ROUND_POINTS with what a win before the knockout rounds scores
-- (non_knockout_points_per_win): the doubling template scores a group win 1 point and a first
-- knockout round win 2, doubling each round; the straight-up template scores 1 point a win
-- throughout. The third-place play-off is no round of the bracket and is not listed: it scores
-- nothing, as in the knockout-only sweepstake.
--
-- The full-tournament doubling template becomes each league's default sweepstake (the owner,
-- 2026-12-10), so slice C's knockout-only doubling template stops being it, and the knockout-only
-- pair say their scope in their names, as a template narrower than its format does.

UPDATE contest_config_templates template
SET is_default = false,
    name = replace(template.name, 'Sweepstakes:', 'Sweepstakes, knockout:'),
    updated_at = now()
FROM sport_leagues league
WHERE league.id = template.sport_league_id
  AND league.url_segment IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND template.contest_type = 'RANDOM_DRAW';

CREATE TEMP TABLE full_tournament_sweepstakes ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS template_id,
  gen_random_uuid() AS scoring_id,
  gen_random_uuid() AS rules_id,
  league.id AS sport_league_id,
  shape.url_segment || '-full-tournament-random-draw-' || shape.kind AS template_key,
  shape.name,
  shape.description,
  shape.place,
  shape.is_default,
  shape.points_per_win,
  shape.round_multiplier,
  -- Where the league's sweepstakes sit in its list: the pair goes in ahead of them.
  (SELECT min(other.sort_order) FROM contest_config_templates other WHERE other.sport_league_id = league.id AND other.contest_type = 'RANDOM_DRAW') AS first_sort_order
FROM (VALUES
  ('world-cup', 'doubling', 'Sweepstakes, full tournament: 1 team each, doubling points', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A group stage win scores 1 point and a Round of 32 win 2, doubling each round to 32 in the final.', 0, true, 2, 2),
  ('world-cup', 'straight-up', 'Sweepstakes, full tournament: 1 team each, 1 point a win', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A win scores 1 point, in the group stage and in every knockout round.', 1, false, 1, 1),
  ('womens-world-cup', 'doubling', 'Sweepstakes, full tournament: 1 team each, doubling points', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A group stage win scores 1 point and a Round of 16 win 2, doubling each round to 16 in the final.', 0, true, 2, 2),
  ('womens-world-cup', 'straight-up', 'Sweepstakes, full tournament: 1 team each, 1 point a win', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A win scores 1 point, in the group stage and in every knockout round.', 1, false, 1, 1),
  ('euro', 'doubling', 'Sweepstakes, full tournament: 1 team each, doubling points', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A group stage win scores 1 point and a Round of 16 win 2, doubling each round to 16 in the final.', 0, true, 2, 2),
  ('euro', 'straight-up', 'Sweepstakes, full tournament: 1 team each, 1 point a win', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A win scores 1 point, in the group stage and in every knockout round.', 1, false, 1, 1),
  ('copa-america', 'doubling', 'Sweepstakes, full tournament: 1 team each, doubling points', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A group stage win scores 1 point, a quarter-final win 2, a semi-final win 4 and the final 8.', 0, true, 2, 2),
  ('copa-america', 'straight-up', 'Sweepstakes, full tournament: 1 team each, 1 point a win', 'Before the first match, the draw deals each entry one of the tournament''s teams at random. A win scores 1 point, in the group stage and in every knockout round.', 1, false, 1, 1)
) AS shape (url_segment, kind, name, description, place, is_default, points_per_win, round_multiplier)
JOIN sport_leagues league ON league.url_segment = shape.url_segment;

-- Make room for the pair where the league's sweepstakes start.
UPDATE contest_config_templates template
SET sort_order = template.sort_order + 2, updated_at = now()
FROM (SELECT DISTINCT sport_league_id, first_sort_order FROM full_tournament_sweepstakes) sweep
WHERE template.sport_league_id = sweep.sport_league_id
  AND template.sort_order >= sweep.first_sort_order;

INSERT INTO contest_scoring_configurations (id, created_at, updated_at, scoring_definition)
SELECT scoring_id, now(), now(), 'KNOCKOUT_ROUND_POINTS' FROM full_tournament_sweepstakes;

INSERT INTO contest_scoring_game_points (configuration_id, scoring_definition, points_per_win, round_multiplier, upset_bonus_per_seed, non_knockout_points_per_win, created_at, updated_at, pick_basis)
SELECT scoring_id, 'KNOCKOUT_ROUND_POINTS', points_per_win, round_multiplier, 0, 1, now(), now(), 'STRAIGHT_UP' FROM full_tournament_sweepstakes;

INSERT INTO contest_rules_configurations (id, contest_type, created_at, updated_at)
SELECT rules_id, 'RANDOM_DRAW', now(), now() FROM full_tournament_sweepstakes;

INSERT INTO contest_rules_random_draws (configuration_id, contest_type, picks_per_entry, counted_scores, created_at, updated_at)
SELECT rules_id, 'RANDOM_DRAW', 1, 1, now(), now() FROM full_tournament_sweepstakes;

INSERT INTO contest_config_templates (id, sport_league_id, contest_type, template_key, name, description, sort_order, is_default, active, coverage_mode, scoring_configuration_id, counts_in_cups, created_at, updated_at, max_entries_per_squad, rules_configuration_id)
SELECT template_id, sport_league_id, 'RANDOM_DRAW', template_key, name, description, first_sort_order + place, is_default, true, 'SEASON', scoring_id, false, now(), now(), 1, rules_id FROM full_tournament_sweepstakes;

-- Every group matchday and every knockout round: the slots of both competitions, less the
-- third-place play-off.
INSERT INTO contest_config_template_slots (id, sport_league_id, template_id, sport_league_competition_slot_id, created_at)
SELECT gen_random_uuid(), sweep.sport_league_id, sweep.template_id, slot.id, now()
FROM full_tournament_sweepstakes sweep
JOIN sport_league_competitions competition ON competition.sport_league_id = sweep.sport_league_id AND competition.code IN ('REGULAR', 'POSTSEASON')
JOIN sport_league_competition_slots slot ON slot.sport_league_competition_id = competition.id
WHERE slot.slot_kind <> 'THIRD_PLACE';
