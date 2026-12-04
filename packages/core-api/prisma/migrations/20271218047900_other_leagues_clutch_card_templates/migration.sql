-- The other leagues' Clutch Card templates (26.2d, #2030), on the NFL's
-- pattern (26.2c). Each league gets the cards its playoff shape calls for (docs/CONTEST-TEMPLATE-GUIDELINES.md):
--   * a single-game knockout (the CFP, men's and women's March Madness): the whole playoff, every
--     postseason slot but the play-in or First Four (its default); the final four (the semifinals
--     and the final); and the final alone;
--   * a series knockout (NBA, NHL, MLB, WNBA): the conference finals, LCS or semifinals (its
--     default), and the finals, one slot each;
--   * a soccer cup (World Cup, Champions League, MLS): the semifinals (conference finals in MLS;
--     the Champions League's two legs are one slot) (its default), and the final, one slot each.
-- Each picks 1 player per tier of the first covered slot's player tier set, the best 4 scores
-- count, and each player scores COMPOSITE_TOTAL. Each league names CLUTCH_CARD_STARS as its player
-- tier profile. Found by the sport's and league's URL segments, the competition's code and the
-- slots' keys, never by id. Sort orders follow each league's existing templates. Whether a card
-- counts in cups, and the Clutch Cup, are 26.3's.

UPDATE "sport_leagues" sl
SET "player_platform_tier_profile_id" = p."id", "updated_at" = now()
FROM "sports" s, "platform_tier_profiles" p
WHERE sl."sport_id" = s."id" AND p."code" = 'CLUTCH_CARD_STARS'
  AND (s."url_segment", sl."url_segment") IN (
    ('football', 'ncaamf'), ('basketball', 'ncaamb'), ('basketball', 'ncaawb'), ('basketball', 'nba'),
    ('basketball', 'wnba'), ('hockey', 'nhl'), ('baseball', 'mlb'), ('soccer', 'world-cup'),
    ('soccer', 'ucl'), ('soccer', 'mls'));

CREATE TEMPORARY TABLE "other_clutch_cards" (
  "sport" TEXT, "league" TEXT, "competition" TEXT, "template_key" TEXT, "name" TEXT, "description" TEXT,
  "position" INT, "is_default" BOOLEAN, "coverage_mode" TEXT, "slot_keys" TEXT[]
) ON COMMIT DROP;
INSERT INTO "other_clutch_cards" VALUES
  -- Single-game knockouts.
  ('football', 'ncaamf', 'CFP', 'ncaamf-clutch-card-playoff', 'Clutch Card: playoff, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the playoff teams'' stars. Each scores their stats in every playoff game they play, and your best 4 count.',
   1, true, 'ALL_LISTED', ARRAY['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']),
  ('football', 'ncaamf', 'CFP', 'ncaamf-clutch-card-final-four', 'Clutch Card: final four, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the semifinalists'' stars. Each scores their stats in the semifinals and the national championship, and your best 4 count.',
   2, false, 'ALL_LISTED', ARRAY['SEMIFINAL', 'FINAL']),
  ('football', 'ncaamf', 'CFP', 'ncaamf-clutch-card-championship', 'Clutch Card: title game, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in the game, and your best 4 count.',
   3, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('basketball', 'ncaamb', 'POSTSEASON', 'ncaamb-clutch-card-tournament', 'Clutch Card: tournament, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the tournament teams'' stars. Each scores their stats in every tournament game they play, and your best 4 count.',
   1, true, 'ALL_LISTED', ARRAY['ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']),
  ('basketball', 'ncaamb', 'POSTSEASON', 'ncaamb-clutch-card-final-four', 'Clutch Card: Final Four, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the Final Four teams'' stars. Each scores their stats in the national semifinals and the championship, and your best 4 count.',
   2, false, 'ALL_LISTED', ARRAY['SEMIFINAL', 'FINAL']),
  ('basketball', 'ncaamb', 'POSTSEASON', 'ncaamb-clutch-card-championship', 'Clutch Card: title game, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in the game, and your best 4 count.',
   3, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('basketball', 'ncaawb', 'POSTSEASON', 'ncaawb-clutch-card-tournament', 'Clutch Card: tournament, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the tournament teams'' stars. Each scores their stats in every tournament game they play, and your best 4 count.',
   1, true, 'ALL_LISTED', ARRAY['ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']),
  ('basketball', 'ncaawb', 'POSTSEASON', 'ncaawb-clutch-card-final-four', 'Clutch Card: Final Four, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the Final Four teams'' stars. Each scores their stats in the national semifinals and the championship, and your best 4 count.',
   2, false, 'ALL_LISTED', ARRAY['SEMIFINAL', 'FINAL']),
  ('basketball', 'ncaawb', 'POSTSEASON', 'ncaawb-clutch-card-championship', 'Clutch Card: title game, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in the game, and your best 4 count.',
   3, false, 'ONE_SLOT', ARRAY['FINAL']),
  -- Series knockouts.
  ('basketball', 'nba', 'POSTSEASON', 'nba-clutch-card-conference-finals', 'Clutch Card: conf. finals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the conference finalists'' stars. Each scores their stats in every game of their series, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('basketball', 'nba', 'POSTSEASON', 'nba-clutch-card-finals', 'Clutch Card: NBA Finals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in every game of the Finals, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('basketball', 'wnba', 'POSTSEASON', 'wnba-clutch-card-semifinals', 'Clutch Card: semifinals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the semifinalists'' stars. Each scores their stats in every game of their series, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('basketball', 'wnba', 'POSTSEASON', 'wnba-clutch-card-finals', 'Clutch Card: WNBA Finals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in every game of the Finals, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('hockey', 'nhl', 'POSTSEASON', 'nhl-clutch-card-conference-finals', 'Clutch Card: conf. finals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the conference finalists'' stars. Each scores their stats in every game of their series, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('hockey', 'nhl', 'POSTSEASON', 'nhl-clutch-card-stanley-cup-final', 'Clutch Card: Stanley Cup, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in every game of the Final, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('baseball', 'mlb', 'POSTSEASON', 'mlb-clutch-card-lcs', 'Clutch Card: LCS, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the LCS teams'' stars. Each scores their stats in every game of their series, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('baseball', 'mlb', 'POSTSEASON', 'mlb-clutch-card-world-series', 'Clutch Card: World Series, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the World Series teams'' stars. Each scores their stats in every game of the series, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']),
  -- Soccer cups.
  ('soccer', 'world-cup', 'POSTSEASON', 'world-cup-clutch-card-semifinals', 'Clutch Card: semifinals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the semifinalists'' stars. Each scores their stats in their semifinal, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('soccer', 'world-cup', 'POSTSEASON', 'world-cup-clutch-card-final', 'Clutch Card: final, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in the final, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('soccer', 'ucl', 'POSTSEASON', 'ucl-clutch-card-semifinals', 'Clutch Card: semifinals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the semifinalists'' stars. Each scores their stats in both legs of their semifinal, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('soccer', 'ucl', 'POSTSEASON', 'ucl-clutch-card-final', 'Clutch Card: final, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in the final, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']),
  ('soccer', 'mls', 'POSTSEASON', 'mls-clutch-card-conference-finals', 'Clutch Card: conf. finals, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the conference finalists'' stars. Each scores their stats in their conference final, and your best 4 count.',
   1, true, 'ONE_SLOT', ARRAY['SEMIFINAL']),
  ('soccer', 'mls', 'POSTSEASON', 'mls-clutch-card-mls-cup', 'Clutch Card: MLS Cup, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the finalists'' stars. Each scores their stats in MLS Cup, and your best 4 count.',
   2, false, 'ONE_SLOT', ARRAY['FINAL']);

CREATE TEMPORARY TABLE "other_clutch_card_new_templates" ON COMMIT DROP AS
SELECT gen_random_uuid() AS "template_id", gen_random_uuid() AS "configuration_id", sl."id" AS "sport_league_id",
  (SELECT coalesce(max(t."sort_order"), 0) FROM "contest_config_templates" t WHERE t."sport_league_id" = sl."id") + c."position" AS "sort_order",
  c.*
FROM "other_clutch_cards" c
JOIN "sports" s ON s."url_segment" = c."sport"
JOIN "sport_leagues" sl ON sl."sport_id" = s."id" AND sl."url_segment" = c."league";

-- A league missing from this database fails the migration rather than being dropped by the JOINs.
DO $$
BEGIN
  IF (SELECT count(*) FROM "other_clutch_card_new_templates") <> (SELECT count(*) FROM "other_clutch_cards") THEN
    RAISE EXCEPTION 'Clutch Card templates: sport league(s) not found: %', (
      SELECT string_agg(DISTINCT c."sport" || '/' || c."league", ', ') FROM "other_clutch_cards" c
      WHERE NOT EXISTS (SELECT 1 FROM "other_clutch_card_new_templates" n WHERE n."template_key" = c."template_key"));
  END IF;
END $$;

INSERT INTO "contest_scoring_configurations" ("id", "updated_at", "scoring_definition")
SELECT "configuration_id", now(), 'COMPOSITE_TOTAL' FROM "other_clutch_card_new_templates";

INSERT INTO "contest_config_templates" ("id", "sport_league_id", "contest_type", "template_key", "name", "description", "sort_order", "is_default", "active", "config_json", "coverage_mode", "scoring_configuration_id", "updated_at")
SELECT "template_id", "sport_league_id", 'CLUTCH_CARD', "template_key", "name", "description", "sort_order", "is_default", true,
  '{"contestType": "CLUTCH_CARD", "picksPerTier": 1, "countedScores": 4, "maxEntriesPerSquad": 1}'::jsonb,
  "coverage_mode"::"PrismaTemplateCoverageMode", "configuration_id", now()
FROM "other_clutch_card_new_templates";

INSERT INTO "contest_config_template_slots" ("sport_league_id", "template_id", "sport_league_competition_slot_id")
SELECT n."sport_league_id", n."template_id", slot."id"
FROM "other_clutch_card_new_templates" n
JOIN "sport_league_competitions" c ON c."sport_league_id" = n."sport_league_id" AND c."code" = n."competition"
JOIN "sport_league_competition_slots" slot ON slot."sport_league_competition_id" = c."id" AND slot."key" = ANY (n."slot_keys");

-- A competition or slot missing from this database fails the migration rather than leaving a card
-- short of a slot.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "other_clutch_card_new_templates" n
    WHERE cardinality(n."slot_keys") <> (SELECT count(*) FROM "contest_config_template_slots" ts WHERE ts."template_id" = n."template_id")
  ) THEN
    RAISE EXCEPTION 'Clutch Card templates: competition or slot not found for: %', (
      SELECT string_agg(n."template_key", ', ') FROM "other_clutch_card_new_templates" n
      WHERE cardinality(n."slot_keys") <> (SELECT count(*) FROM "contest_config_template_slots" ts WHERE ts."template_id" = n."template_id"));
  END IF;
END $$;
