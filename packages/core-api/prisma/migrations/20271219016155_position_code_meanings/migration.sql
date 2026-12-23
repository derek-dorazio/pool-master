-- #3602: every position code a feed sends has a row, so only an unknown code warns.
--
-- A roster sync raises one warning per league, Provider and position code that no row names.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'POSITION_UNMAPPED';

-- What a code means: a position of the league, or the feed's own spelling of no position. The
-- position is set exactly when the code names one.
CREATE TYPE "PrismaPositionProviderCodeMeaning" AS ENUM ('NAMES_POSITION', 'STATES_NO_POSITION');

ALTER TABLE "sport_league_position_provider_mappings"
  ADD COLUMN "meaning" "PrismaPositionProviderCodeMeaning" NOT NULL DEFAULT 'NAMES_POSITION';
ALTER TABLE "sport_league_position_provider_mappings" ALTER COLUMN "meaning" DROP DEFAULT;
ALTER TABLE "sport_league_position_provider_mappings" ALTER COLUMN "sport_league_position_id" DROP NOT NULL;
ALTER TABLE "sport_league_position_provider_mappings"
  ADD CONSTRAINT "sport_league_position_provider_mappings_meaning_position_check"
  CHECK (("meaning" = 'NAMES_POSITION') = ("sport_league_position_id" IS NOT NULL));

-- Positions the feed sends that no field picks, recorded 12-22 (tests/fixtures/balldontlie/*/recorded-players.json):
-- the NFL's linebacker and college football's cornerback.
INSERT INTO "sport_league_positions" ("sport_league_id", "code", "display_order", "is_field_eligible", "baseline_rating", "updated_at")
SELECT v.sport_league_id, v.code, (SELECT COALESCE(MAX(p."display_order"), 0) + 1 FROM "sport_league_positions" p WHERE p."sport_league_id" = v.sport_league_id), false, 0, CURRENT_TIMESTAMP
FROM (VALUES
  ('f91f2566-1978-4171-a706-ae417c4d601a'::uuid, 'LB'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'CB')
) AS v(sport_league_id, code)
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_positions" e WHERE e."sport_league_id" = v.sport_league_id AND e."code" = v.code);

-- Each code the recorded players send, at the BALLDONTLIE provider league mapping of its league:
-- the two new positions, MLB's spelled-out positions (each the position its abbreviation names;
-- a left fielder is an OF, as LF is), and the feeds' spellings of no position.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "meaning", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT lm."sport_league_id", v.meaning::"PrismaPositionProviderCodeMeaning", pos."id", lm."id", v.provider_code, CURRENT_TIMESTAMP
FROM (VALUES
  ('f91f2566-1978-4171-a706-ae417c4d601a'::uuid, 'nfl', 'NAMES_POSITION', 'LB', 'LB'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'ncaaf', 'NAMES_POSITION', 'CB', 'CB'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'NAMES_POSITION', 'RP', 'Relief Pitcher'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'NAMES_POSITION', 'SP', 'Starting Pitcher'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'NAMES_POSITION', 'C', 'Catcher'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'NAMES_POSITION', 'SS', 'Shortstop'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'NAMES_POSITION', '2B', 'Second Baseman'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'NAMES_POSITION', 'OF', 'Left Fielder'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61'::uuid, 'wnba', 'STATES_NO_POSITION', NULL, 'NA'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc'::uuid, 'ncaab', 'STATES_NO_POSITION', NULL, 'Not Available'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'ncaaf', 'STATES_NO_POSITION', NULL, '-')
) AS v(sport_league_id, provider_league_code, meaning, position_code, provider_code)
JOIN "sport_league_provider_mappings" lm ON lm."sport_league_id" = v.sport_league_id
JOIN "provider_leagues" pl ON pl."id" = lm."provider_league_id" AND pl."code" = v.provider_league_code
JOIN "providers" pr ON pr."id" = pl."provider_id" AND pr."code" = 'BALLDONTLIE'
LEFT JOIN "sport_league_positions" pos ON pos."sport_league_id" = v.sport_league_id AND pos."code" = v.position_code
WHERE (v.position_code IS NULL OR pos."id" IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM "sport_league_position_provider_mappings" e
    WHERE e."sport_league_provider_mapping_id" = lm."id" AND e."provider_code" = v.provider_code
  );
