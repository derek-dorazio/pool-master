-- 26.1 (#2030): a slot holds a team (FIELD) tier set and a player (PLAYER) tier set side by side.
-- The Super Bowl is a starting point for a tiered contest on its teams and for a Clutch Card on
-- their players, each from its own set. The set kind joins the tier's keys, and a valuation's tier
-- key carries it, so a valuation never sits in the other kind's tier.

CREATE TYPE "TierSetKind" AS ENUM ('FIELD', 'PLAYER');

ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'BUILD_PLAYER_TIER_SETS';

ALTER TABLE "sport_event_slot_participant_valuations" DROP CONSTRAINT "sport_event_slot_valuations_tier_fkey";
DROP INDEX "sport_event_slot_tiers_slot_id_key";
DROP INDEX "sport_event_slot_tiers_sport_event_slot_id_tier_key_key";
DROP INDEX "sport_event_slot_tiers_sport_event_slot_id_tier_number_key";

-- Every set stored so far is a team set.
ALTER TABLE "sport_event_slot_participant_valuations" ADD COLUMN "set_kind" "TierSetKind" NOT NULL DEFAULT 'FIELD';
ALTER TABLE "sport_event_slot_tiers" ADD COLUMN "set_kind" "TierSetKind" NOT NULL DEFAULT 'FIELD';

CREATE UNIQUE INDEX "sport_event_slot_tiers_sport_event_slot_id_set_kind_tier_ke_key" ON "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "tier_key");
CREATE UNIQUE INDEX "sport_event_slot_tiers_sport_event_slot_id_set_kind_tier_nu_key" ON "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "tier_number");
CREATE UNIQUE INDEX "sport_event_slot_tiers_slot_id_key" ON "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "id");

ALTER TABLE "sport_event_slot_participant_valuations" ADD CONSTRAINT "sport_event_slot_valuations_tier_fkey" FOREIGN KEY ("sport_event_slot_id", "set_kind", "sport_event_slot_tier_id") REFERENCES "sport_event_slot_tiers"("sport_event_slot_id", "set_kind", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- The league's player tier profile: null until the migration that seeds its Clutch Card templates
-- names one (26.2).
ALTER TABLE "sport_leagues" ADD COLUMN "player_platform_tier_profile_id" UUID;
CREATE INDEX "sport_leagues_player_platform_tier_profile_id_idx" ON "sport_leagues"("player_platform_tier_profile_id");
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_player_platform_tier_profile_id_fkey" FOREIGN KEY ("player_platform_tier_profile_id") REFERENCES "platform_tier_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A Clutch Card's stars (the old setups' 1 star per tier from six tiers of five, #2059): its
-- players ordered by their ratings, five in each tier but the last, which takes everyone left.
INSERT INTO "platform_tier_profiles" ("code", "name", "description", "type", "tier_count", "tier_size", "last_tier", "updated_at") VALUES
  ('CLUTCH_CARD_STARS', '6 tiers of 5, by rating', 'Equal groups by player rating: six tiers, five in each but the last, which takes everyone left. For a Clutch Card''s stars, the players of the teams still in.', 'EQUAL_GROUPS', 6, 5, 'ALL_REMAINING', CURRENT_TIMESTAMP);

INSERT INTO "platform_tier_profile_sources" ("platform_tier_profile_id", "order_index", "basis")
SELECT p."id", 0, 'RATING'::"PrismaFieldOrderBasis"
FROM "platform_tier_profiles" p
WHERE p."code" = 'CLUTCH_CARD_STARS';
