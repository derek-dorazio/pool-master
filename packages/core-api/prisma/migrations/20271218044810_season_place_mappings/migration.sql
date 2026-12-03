-- 10h.4b (#2442): a SEASON_PLACE slot mapping names the provider's season type and its own week
-- or round in it as typed columns. Every PROVIDER_CODE row whose value is a season code (`REG:5`,
-- `POST:3`, `PLAYIN`) is converted once, here; PROVIDER_CODE stays for vendor ids. This is the
-- only place a season code is ever read apart.

ALTER TABLE "sport_league_competition_slot_provider_mappings"
  ADD COLUMN "provider_season_type" "PrismaProviderSeasonType",
  ADD COLUMN "provider_place" INTEGER,
  DROP CONSTRAINT "competition_slot_provider_mappings_value";

UPDATE "sport_league_competition_slot_provider_mappings"
SET "match_type" = 'SEASON_PLACE',
    "provider_season_type" = (CASE split_part("provider_value", ':', 1)
      WHEN 'REG' THEN 'REGULAR_SEASON'
      WHEN 'POST' THEN 'POSTSEASON'
      WHEN 'PLAYIN' THEN 'PLAY_IN'
    END)::"PrismaProviderSeasonType",
    "provider_place" = NULLIF(split_part("provider_value", ':', 2), '')::INTEGER,
    "provider_value" = NULL,
    "updated_at" = now()
WHERE "match_type" = 'PROVIDER_CODE' AND "provider_value" ~ '^(REG|POST):[0-9]+$|^PLAYIN$';

-- A PROVIDER_CODE row that still looks like a season code was not converted: stop, never guess.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "sport_league_competition_slot_provider_mappings"
    WHERE "match_type" = 'PROVIDER_CODE' AND "provider_value" ~ '^(REG|POST|PLAYIN)'
  ) THEN
    RAISE EXCEPTION 'A PROVIDER_CODE slot mapping still holds a season code the conversion did not read';
  END IF;
END $$;

-- A provider value is set exactly for PROVIDER_CODE and NAME_PATTERN; a season type exactly for
-- SEASON_PLACE; a place only for SEASON_PLACE.
ALTER TABLE "sport_league_competition_slot_provider_mappings"
  ADD CONSTRAINT "competition_slot_provider_mappings_value"
    CHECK (("match_type" IN ('PROVIDER_CODE', 'NAME_PATTERN')) = ("provider_value" IS NOT NULL)),
  ADD CONSTRAINT "competition_slot_provider_mappings_season_type"
    CHECK (("match_type" = 'SEASON_PLACE') = ("provider_season_type" IS NOT NULL)),
  ADD CONSTRAINT "competition_slot_provider_mappings_place"
    CHECK ("match_type" = 'SEASON_PLACE' OR "provider_place" IS NULL);

-- A season type and place name at most one slot of the league's provider mapping.
CREATE UNIQUE INDEX "competition_slot_provider_mappings_season_place_key"
  ON "sport_league_competition_slot_provider_mappings"("sport_league_provider_mapping_id", "provider_season_type", "provider_place")
  NULLS NOT DISTINCT
  WHERE "match_type" = 'SEASON_PLACE';
