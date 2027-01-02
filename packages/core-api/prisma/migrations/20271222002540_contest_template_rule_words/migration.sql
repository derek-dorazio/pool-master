-- #4623: what the preset contest descriptions leave out of their own rules.

-- A survivor entry goes out on a pick it never made, and on a tie where its games can end level,
-- not only on a loss. Some presets already say a draw.
UPDATE contest_config_templates
SET description = replace(description, 'A loss or a draw puts the entry out', 'A loss, a draw or a missed pick puts the entry out')
WHERE contest_type = 'SURVIVOR';

UPDATE contest_config_templates
SET description = replace(description, 'A draw or a loss puts the entry out', 'A loss, a draw or a missed pick puts the entry out')
WHERE contest_type = 'SURVIVOR';

UPDATE contest_config_templates t
SET description = replace(
  t.description,
  'A loss puts the entry out',
  CASE WHEN EXISTS (
    SELECT 1
    FROM contest_config_template_slots ts
    JOIN sport_league_competition_slots s ON s.id = ts.sport_league_competition_slot_id
    WHERE ts.template_id = t.id
      AND s.can_end_tied
      AND s.series_format = 'SINGLE_GAME'
  ) THEN 'A loss, a tie or a missed pick puts the entry out'
  ELSE 'A loss or a missed pick puts the entry out' END
)
WHERE t.contest_type = 'SURVIVOR';

-- A bracket over best-of series picks the winner of each series, not of each game.
UPDATE contest_config_templates t
SET description = regexp_replace(t.description, '^Pick the winner of every (game|match) to the final', 'Pick every winner to the final')
WHERE t.contest_type = 'BRACKET'
  AND EXISTS (
    SELECT 1
    FROM contest_config_template_slots ts
    JOIN sport_league_competition_slots s ON s.id = ts.sport_league_competition_slot_id
    WHERE ts.template_id = t.id
      AND s.series_format <> 'SINGLE_GAME'
  );
