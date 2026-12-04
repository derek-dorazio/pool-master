-- The NFL's Clutch Card templates (26.2c, #2030): a single-game knockout gets a card on the whole
-- playoff, one on the final four (the conference championships and the Super Bowl) and one on the
-- final. Each picks 1 player per tier of the first covered slot's player tier set, the best 4
-- scores count, and each player scores COMPOSITE_TOTAL: their stored Game scores under the league's
-- scoring profile, summed over every covered Game. The league names CLUTCH_CARD_STARS as its player
-- tier profile, which a league offering a player-pick template must. Found by the sport's and
-- league's URL segments and the slots' keys, never by id.

UPDATE "sport_leagues" sl
SET "player_platform_tier_profile_id" = p."id", "updated_at" = now()
FROM "sports" s, "platform_tier_profiles" p
WHERE sl."sport_id" = s."id" AND s."url_segment" = 'football' AND sl."url_segment" = 'nfl'
  AND p."code" = 'CLUTCH_CARD_STARS';

CREATE TEMPORARY TABLE "nfl_clutch_cards" ("template_key" TEXT, "name" TEXT, "description" TEXT, "sort_order" INT, "is_default" BOOLEAN, "coverage_mode" TEXT, "slot_keys" TEXT[]) ON COMMIT DROP;
INSERT INTO "nfl_clutch_cards" VALUES
  ('nfl-clutch-card-playoffs', 'Clutch Card: playoffs, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the playoff teams'' stars. Each scores their stats in every playoff game they play, and your best 4 count.',
   15, true, 'ALL_LISTED', ARRAY['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']),
  ('nfl-clutch-card-final-four', 'Clutch Card: final four, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the last 4 teams'' stars. Each scores their stats in the conference championships and the Super Bowl, and your best 4 count.',
   16, false, 'ALL_LISTED', ARRAY['SEMIFINAL', 'FINAL']),
  ('nfl-clutch-card-super-bowl', 'Clutch Card: Super Bowl, 1 player per tier, best 4 count',
   'Pick 1 player from each tier of the 2 Super Bowl teams'' stars. Each scores their stats in the game, and your best 4 count.',
   17, false, 'ONE_SLOT', ARRAY['FINAL']);

CREATE TEMPORARY TABLE "nfl_clutch_card_new_templates" ON COMMIT DROP AS
SELECT gen_random_uuid() AS "template_id", gen_random_uuid() AS "configuration_id", sl."id" AS "sport_league_id", c.*
FROM "nfl_clutch_cards" c
JOIN "sport_leagues" sl ON sl."url_segment" = 'nfl'
JOIN "sports" s ON s."id" = sl."sport_id" AND s."url_segment" = 'football';

INSERT INTO "contest_scoring_configurations" ("id", "updated_at", "scoring_definition")
SELECT "configuration_id", now(), 'COMPOSITE_TOTAL' FROM "nfl_clutch_card_new_templates";

INSERT INTO "contest_config_templates" ("id", "sport_league_id", "contest_type", "template_key", "name", "description", "sort_order", "is_default", "active", "config_json", "coverage_mode", "scoring_configuration_id", "updated_at")
SELECT "template_id", "sport_league_id", 'CLUTCH_CARD', "template_key", "name", "description", "sort_order", "is_default", true,
  '{"contestType": "CLUTCH_CARD", "picksPerTier": 1, "countedScores": 4, "maxEntriesPerSquad": 1}'::jsonb,
  "coverage_mode"::"PrismaTemplateCoverageMode", "configuration_id", now()
FROM "nfl_clutch_card_new_templates";

INSERT INTO "contest_config_template_slots" ("sport_league_id", "template_id", "sport_league_competition_slot_id")
SELECT n."sport_league_id", n."template_id", slot."id"
FROM "nfl_clutch_card_new_templates" n
JOIN "sport_league_competitions" c ON c."sport_league_id" = n."sport_league_id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" slot ON slot."sport_league_competition_id" = c."id" AND slot."key" = ANY (n."slot_keys");
