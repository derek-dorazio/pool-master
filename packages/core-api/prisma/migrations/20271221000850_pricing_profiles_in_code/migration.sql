-- Pricing profiles are fixed in code (#4427): each sport league names one by its enum code, and the
-- tables that held the profiles go. What a profile is, is its PricingProfileDefinition.

CREATE TYPE "PrismaPricingProfile" AS ENUM ('STANDARD', 'STANDARD_BY_SEED');

-- Each league keeps the profile it names. One naming a profile that is not carried into code
-- (Small, or one made on screen) takes the default.
ALTER TABLE sport_leagues ADD COLUMN pricing_profile "PrismaPricingProfile";
UPDATE sport_leagues
SET pricing_profile = CASE platform_pricing_profiles.code WHEN 'STANDARD_BY_SEED' THEN 'STANDARD_BY_SEED'::"PrismaPricingProfile" ELSE 'STANDARD'::"PrismaPricingProfile" END
FROM platform_pricing_profiles
WHERE platform_pricing_profiles.id = sport_leagues.platform_pricing_profile_id;
ALTER TABLE sport_leagues ALTER COLUMN pricing_profile SET NOT NULL;
-- Its foreign key and index go with the column.
ALTER TABLE sport_leagues DROP COLUMN platform_pricing_profile_id;

-- A slot keeps only the budget its prices were worked out from.
ALTER TABLE sport_event_slots DROP CONSTRAINT sport_event_slots_pricing_together;
ALTER TABLE sport_event_slots
  DROP COLUMN platform_pricing_profile_id,
  DROP COLUMN pricing_unit,
  DROP COLUMN top_share_percent,
  DROP COLUMN floor_share_percent,
  DROP COLUMN steepness;

DROP TABLE platform_pricing_profile_sources;
DROP TABLE platform_pricing_profiles;
