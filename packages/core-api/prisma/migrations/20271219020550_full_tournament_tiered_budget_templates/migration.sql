-- #3075: full-tournament tiered and budget contests. The three tournaments whose group stage is
-- its own REGULAR competition (#2971 slice B) and whose knockout already takes tiered and budget
-- (more than eight teams) take a tiered and a budget template covering the whole Season (SEASON
-- coverage): every group matchday and every knockout round. Copa America, whose knockout is eight
-- teams and takes neither, takes none.
--
-- The full-tournament pair becomes each league's default tiered and budget template (the owner,
-- 2026-12-24), so the knockout-only pair stop being it and stay offered, and say their scope in
-- their names, as the full-tournament pair do. The pair goes in ahead of the league's tiered and
-- budget templates.
--
-- The roster is picked once, from the tier set or prices of the first slot the contest covers,
-- the first group matchday, which every team of the Season plays; the contest is made and offered
-- only once every Season team holds a tier or a price there. Each picked team scores in every
-- covered event until it is out, as the full-tournament sweepstake's does: a group stage win 1
-- point, a first knockout round win 2, doubling each round. Every pick counts in each event and
-- the contest total is the sum of its events, as the description says.

UPDATE contest_config_templates template
SET is_default = false,
    name = CASE template.contest_type
      WHEN 'TIERED' THEN 'Tiered: knockout, 1 team per tier, doubling points'
      ELSE 'Budget: knockout, 4 under the cap, doubling points'
    END,
    updated_at = now()
FROM sport_leagues league
WHERE league.id = template.sport_league_id
  AND template.template_key IN (league.url_segment || '-tiered-pick-4', league.url_segment || '-budget-pick-4')
  AND league.url_segment IN ('world-cup', 'womens-world-cup', 'euro');

CREATE TEMP TABLE full_tournament_rosters ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS template_id,
  gen_random_uuid() AS scoring_id,
  gen_random_uuid() AS rules_id,
  league.id AS sport_league_id,
  shape.url_segment || '-full-tournament-' || shape.kind AS template_key,
  shape.contest_type,
  shape.name,
  shape.description,
  shape.place,
  -- Where the league's tiered and budget templates sit in its list: the pair goes in ahead of them.
  (SELECT min(other.sort_order) FROM contest_config_templates other WHERE other.sport_league_id = league.id AND other.contest_type IN ('TIERED', 'BUDGET_PICK')) AS first_sort_order
FROM (VALUES
  ('world-cup', 'tiered-pick-4', 'TIERED', 'Tiered: full tournament, 1 team per tier, doubling points', 'Before the first match, pick 1 team from each of 4 tiers; all four count in each round, and the rounds add up. A group win scores 1 point and a Round of 32 win 2, doubling each round to 32 in the final.', 0),
  ('world-cup', 'budget-pick-4', 'BUDGET_PICK', 'Budget: full tournament, 4 under the cap, doubling points', 'Before the first match, pick 4 teams under the cap; all four count in each round, and the rounds add up. A group win scores 1 point and a Round of 32 win 2, doubling each round to 32 in the final.', 1),
  ('womens-world-cup', 'tiered-pick-4', 'TIERED', 'Tiered: full tournament, 1 team per tier, doubling points', 'Before the first match, pick 1 team from each of 4 tiers; all four count in each round, and the rounds add up. A group win scores 1 point and a Round of 16 win 2, doubling each round to 16 in the final.', 0),
  ('womens-world-cup', 'budget-pick-4', 'BUDGET_PICK', 'Budget: full tournament, 4 under the cap, doubling points', 'Before the first match, pick 4 teams under the cap; all four count in each round, and the rounds add up. A group win scores 1 point and a Round of 16 win 2, doubling each round to 16 in the final.', 1),
  ('euro', 'tiered-pick-4', 'TIERED', 'Tiered: full tournament, 1 team per tier, doubling points', 'Before the first match, pick 1 team from each of 4 tiers; all four count in each round, and the rounds add up. A group win scores 1 point and a Round of 16 win 2, doubling each round to 16 in the final.', 0),
  ('euro', 'budget-pick-4', 'BUDGET_PICK', 'Budget: full tournament, 4 under the cap, doubling points', 'Before the first match, pick 4 teams under the cap; all four count in each round, and the rounds add up. A group win scores 1 point and a Round of 16 win 2, doubling each round to 16 in the final.', 1)
) AS shape (url_segment, kind, contest_type, name, description, place)
JOIN sport_leagues league ON league.url_segment = shape.url_segment;

-- Make room for the pair where the league's tiered and budget templates start.
UPDATE contest_config_templates template
SET sort_order = template.sort_order + 2, updated_at = now()
FROM (SELECT DISTINCT sport_league_id, first_sort_order FROM full_tournament_rosters) roster
WHERE template.sport_league_id = roster.sport_league_id
  AND template.sort_order >= roster.first_sort_order;

INSERT INTO contest_scoring_configurations (id, created_at, updated_at, scoring_definition)
SELECT scoring_id, now(), now(), 'KNOCKOUT_ROUND_POINTS' FROM full_tournament_rosters;

INSERT INTO contest_scoring_game_points (configuration_id, scoring_definition, points_per_win, round_multiplier, upset_bonus_per_seed, non_knockout_points_per_win, created_at, updated_at, pick_basis)
SELECT scoring_id, 'KNOCKOUT_ROUND_POINTS', 2, 2, 0, 1, now(), now(), 'STRAIGHT_UP' FROM full_tournament_rosters;

INSERT INTO contest_rules_configurations (id, contest_type, created_at, updated_at)
SELECT rules_id, contest_type::"PrismaContestType", now(), now() FROM full_tournament_rosters;

INSERT INTO contest_rules_tier_picks (configuration_id, contest_type, picks_per_tier, counted_scores, created_at, updated_at)
SELECT rules_id, 'TIERED', 1, 4, now(), now() FROM full_tournament_rosters WHERE contest_type = 'TIERED';

INSERT INTO contest_rules_budget_picks (configuration_id, contest_type, roster_size, counted_scores, created_at, updated_at)
SELECT rules_id, 'BUDGET_PICK', 4, 4, now(), now() FROM full_tournament_rosters WHERE contest_type = 'BUDGET_PICK';

INSERT INTO contest_config_templates (id, sport_league_id, contest_type, template_key, name, description, sort_order, is_default, active, coverage_mode, scoring_configuration_id, counts_in_cups, created_at, updated_at, max_entries_per_squad, rules_configuration_id)
SELECT template_id, sport_league_id, contest_type::"PrismaContestType", template_key, name, description, first_sort_order + place, true, true, 'SEASON', scoring_id, false, now(), now(), 1, rules_id FROM full_tournament_rosters;

-- Every slot of both competitions: each group matchday and the whole knockout.
INSERT INTO contest_config_template_slots (id, sport_league_id, template_id, sport_league_competition_slot_id, created_at)
SELECT gen_random_uuid(), roster.sport_league_id, roster.template_id, slot.id, now()
FROM full_tournament_rosters roster
JOIN sport_league_competitions competition ON competition.sport_league_id = roster.sport_league_id AND competition.code IN ('REGULAR', 'POSTSEASON')
JOIN sport_league_competition_slots slot ON slot.sport_league_competition_id = competition.id;
