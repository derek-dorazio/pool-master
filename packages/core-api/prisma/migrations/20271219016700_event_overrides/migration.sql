-- #3285: a root admin's correction of a sport event's name or venue is an AdminOverride keyed by
-- the event, which the events sync holds to while it stands. It replaces the event edit's silent
-- write over the feed.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'EVENT_NAME';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'EVENT_VENUE';

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "sport_event_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_participant_id", "sport_league_season_id", "participant_id", "sport_event_slot_participant_valuation_id", "sport_event_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_event_subject"
  CHECK (("fact"::text IN ('EVENT_NAME', 'EVENT_VENUE')) = ("sport_event_id" IS NOT NULL));

-- One standing override per fact and event; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_event_key" ON "admin_overrides"("fact", "sport_event_id")
  WHERE "status" <> 'CLOSED' AND "sport_event_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_sport_event_id_fact_idx" ON "admin_overrides"("sport_event_id", "fact");

-- AddForeignKey: RESTRICT, as every override subject key: an event's delete removes its overrides
-- first as a named step, so no delete loses an admin's value and its history by a cascade.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
