-- 10h.4b (#2442): a finding about a place the feed put games in names it typed, as SEASON_PLACE
-- mappings hold it (a season type and the vendor's week or round), never as a code string in
-- provider_value. Every SLOT_VALUE_UNMAPPED and SLOT_OUTSIDE_SEASON finding that holds a season
-- code is converted once, here, whatever its status, resolved findings too, so no season code is
-- left in provider_value as history to be mistaken for a current one.

ALTER TABLE "provider_sync_findings"
  ADD COLUMN "provider_season_type" "PrismaProviderSeasonType",
  ADD COLUMN "provider_place" INTEGER;

UPDATE "provider_sync_findings"
SET "provider_season_type" = (CASE split_part("provider_value", ':', 1)
      WHEN 'REG' THEN 'REGULAR_SEASON'
      WHEN 'POST' THEN 'POSTSEASON'
      WHEN 'PLAYIN' THEN 'PLAY_IN'
    END)::"PrismaProviderSeasonType",
    "provider_place" = NULLIF(split_part("provider_value", ':', 2), '')::INTEGER,
    "provider_value" = NULL,
    "updated_at" = now()
WHERE "kind" IN ('SLOT_VALUE_UNMAPPED', 'SLOT_OUTSIDE_SEASON')
  AND "provider_value" ~ '^(REG|POST):[0-9]+$|^PLAYIN$';

-- A place is a season type, with or without the vendor's place in it, or a vendor id: never both.
ALTER TABLE "provider_sync_findings"
  ADD CONSTRAINT "provider_sync_findings_season_place"
    CHECK ("provider_season_type" IS NULL OR "provider_value" IS NULL),
  ADD CONSTRAINT "provider_sync_findings_place_has_season_type"
    CHECK ("provider_place" IS NULL OR "provider_season_type" IS NOT NULL);

DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id") NULLS NOT DISTINCT;
