-- #3286 (epic #3280, slice 2c): a field row's ranking, seed, odds and status are facts a root admin
-- may override. Ranking, seed and odds are fills (the feed's first value replaces the entry); status
-- is a correction (it holds the feed's differing status out). Each override is keyed by the field
-- row itself, so it outlives a provider switch.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'FIELD_ROW_RANKING';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'FIELD_ROW_SEED';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'FIELD_ROW_ODDS_TO_WIN';
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'FIELD_ROW_STATUS';

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "sport_event_participant_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_participant_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_field_row_subject"
  CHECK (("fact"::text IN ('FIELD_ROW_RANKING', 'FIELD_ROW_SEED', 'FIELD_ROW_ODDS_TO_WIN', 'FIELD_ROW_STATUS')) = ("sport_event_participant_id" IS NOT NULL));

-- One standing override per fact and field row; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_field_row_key" ON "admin_overrides"("fact", "sport_event_participant_id")
  WHERE "status" <> 'CLOSED' AND "sport_event_participant_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_sport_event_participant_id_fact_idx" ON "admin_overrides"("sport_event_participant_id", "fact");

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_participant_id_fkey" FOREIGN KEY ("sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
