-- An event slot's own tiers (#3289): beside the tier size it already keeps, what its last tier
-- takes. A slot's layout is its own or its sport league's tier profile's as a whole, never a mix.

ALTER TABLE "sport_event_slots"
  ADD COLUMN "last_tier" "PrismaPlatformTierProfileLastTier",
  ADD COLUMN "last_tier_max" INTEGER;

-- A slot with a size of its own was tiered with its profile's last-tier rule, so that is its rule.
UPDATE "sport_event_slots" AS slot
SET "last_tier" = profile."last_tier", "last_tier_max" = profile."last_tier_max"
FROM "platform_tier_profiles" AS profile
WHERE slot."tier_size" IS NOT NULL
  AND profile."id" = slot."platform_tier_profile_id"
  AND profile."type" = 'EQUAL_GROUPS';

-- The API has refused a size for a RANGES profile, whose ranges place the field, so no row should
-- have one; a size left there set nothing and goes.
UPDATE "sport_event_slots" SET "tier_size" = NULL WHERE "tier_size" IS NOT NULL AND "last_tier" IS NULL;

-- A root admin may set a slot's tiers before its field is first placed, when it names no profile yet.
ALTER TABLE "sport_event_slots" DROP CONSTRAINT "sport_event_slots_tier_size_with_profile";
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_own_tiers_whole" CHECK (
  ("tier_size" IS NULL) = ("last_tier" IS NULL)
);
-- The same check as a tier profile's own (platform_tier_profiles_last_tier_max_when_capped).
ALTER TABLE "sport_event_slots" ADD CONSTRAINT "sport_event_slots_last_tier_max_when_capped" CHECK (
  ("last_tier_max" IS NOT NULL) = ("last_tier" IS NOT NULL AND "last_tier" = 'CAPPED')
  AND ("last_tier_max" IS NULL OR "last_tier_max" BETWEEN 1 AND 500)
);
