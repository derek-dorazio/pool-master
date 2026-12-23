-- #3287 (epic #3280, slice 2d): a field row's tier and price in a slot's tier set are facts a root
-- admin may correct by hand. Each hand placement is an override keyed by the row's valuation in
-- that set, so the tiering and pricing calculations go on placing every other row; the whole-event
-- freeze that ValuationSource.MANUAL carried retires with the value.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'SLOT_VALUATION_TIER';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'SLOT_VALUATION_PRICE';

-- A valuation's source column now says only which basis the calculation used. A hand-set value
-- (QA data only; there is no production) has no basis, so its source is cleared before MANUAL goes.
UPDATE "sport_event_slot_participant_valuations" SET "tier_assigned_source" = NULL WHERE "tier_assigned_source" = 'MANUAL';
UPDATE "sport_event_slot_participant_valuations" SET "price_assigned_source" = NULL WHERE "price_assigned_source" = 'MANUAL';

-- AlterEnum
CREATE TYPE "ValuationSource_new" AS ENUM ('AUTO_ODDS', 'AUTO_RANKING', 'AUTO_SEED', 'AUTO_RATING');
ALTER TABLE "sport_event_slot_participant_valuations" ALTER COLUMN "tier_assigned_source" TYPE "ValuationSource_new" USING ("tier_assigned_source"::text::"ValuationSource_new");
ALTER TABLE "sport_event_slot_participant_valuations" ALTER COLUMN "price_assigned_source" TYPE "ValuationSource_new" USING ("price_assigned_source"::text::"ValuationSource_new");
ALTER TYPE "ValuationSource" RENAME TO "ValuationSource_old";
ALTER TYPE "ValuationSource_new" RENAME TO "ValuationSource";
DROP TYPE "public"."ValuationSource_old";

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "sport_event_slot_participant_valuation_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_participant_id", "sport_league_season_id", "participant_id", "sport_event_slot_participant_valuation_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_valuation_subject"
  CHECK (("fact"::text IN ('SLOT_VALUATION_TIER', 'SLOT_VALUATION_PRICE')) = ("sport_event_slot_participant_valuation_id" IS NOT NULL));

-- One standing override per fact and valuation; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_valuation_key" ON "admin_overrides"("fact", "sport_event_slot_participant_valuation_id")
  WHERE "status" <> 'CLOSED' AND "sport_event_slot_participant_valuation_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_valuation_fact_idx" ON "admin_overrides"("sport_event_slot_participant_valuation_id", "fact");

-- AddForeignKey: Restrict, so a writer never deletes a valuation an override is keyed to; the
-- valuation writer updates such a row in place, and a deliberate delete removes its overrides first.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_valuation_fkey" FOREIGN KEY ("sport_event_slot_participant_valuation_id") REFERENCES "sport_event_slot_participant_valuations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
