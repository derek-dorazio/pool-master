-- #3285: a root admin's correction of a participant's name, nationality or status is an
-- AdminOverride keyed by the participant, which the field, events and roster syncs hold to while it
-- stands. It replaces the participant edit's silent write over the feed. A subject in no event
-- and no Season.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'PARTICIPANT_NAME';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'PARTICIPANT_NATIONALITY';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'PARTICIPANT_STATUS';

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "participant_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_participant_id", "sport_league_season_id", "participant_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_participant_subject"
  CHECK (("fact"::text IN ('PARTICIPANT_NAME', 'PARTICIPANT_NATIONALITY', 'PARTICIPANT_STATUS')) = ("participant_id" IS NOT NULL));

-- One standing override per fact and participant; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_participant_key" ON "admin_overrides"("fact", "participant_id")
  WHERE "status" <> 'CLOSED' AND "participant_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_participant_id_fact_idx" ON "admin_overrides"("participant_id", "fact");

-- AddForeignKey: RESTRICT, as every override subject key: a participant's delete removes its
-- overrides first as a named step, so no delete loses an admin's value and its history by a cascade.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
