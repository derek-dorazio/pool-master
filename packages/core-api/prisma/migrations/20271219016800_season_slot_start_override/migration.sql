-- #3498: a root admin enters a Season slot's start where its feed sent none, or a day only, and no
-- Game can carry it (a golf tournament or a race before its first results). A fill, an AdminOverride
-- keyed by the Season slot: the feed's first timed start, or a placed Game's timed kickoff, replaces
-- it. The slot's start column holds the value; the override says whose it is.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'SEASON_SLOT_START';

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "season_slot_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_participant_id", "sport_league_season_id", "participant_id", "sport_event_slot_participant_valuation_id", "sport_event_id", "season_slot_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_season_slot_subject"
  CHECK (("fact"::text = 'SEASON_SLOT_START') = ("season_slot_id" IS NOT NULL));

-- One standing override per fact and Season slot; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_season_slot_key" ON "admin_overrides"("fact", "season_slot_id")
  WHERE "status" <> 'CLOSED' AND "season_slot_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_season_slot_id_fact_idx" ON "admin_overrides"("season_slot_id", "fact");

-- AddForeignKey: RESTRICT, as every override subject key: a Season slot's delete removes its
-- overrides first as a named step, so no delete loses an admin's value and its history by a cascade.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
