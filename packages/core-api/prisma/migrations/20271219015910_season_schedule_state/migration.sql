-- #2644: a Season says whether its schedule is complete. A feed that states it writes it (the push
-- provider's EVENTS document); otherwise a root admin enters it as a fill, an AdminOverride keyed by
-- the Season itself: the first override subject that is in no event. Every existing Season starts
-- null (no source has said). An all-slots cup crowns only once its Season is COMPLETE.

-- CreateEnum
CREATE TYPE "PrismaSeasonScheduleState" AS ENUM ('INCOMPLETE', 'COMPLETE');

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'SEASON_SCHEDULE_STATE';

-- AlterEnum: a crowning run of a Season's cups (CROWN_DUE_CUPS of SEASON) is about the Season.
ALTER TYPE "PrismaBackgroundJobSubjectKind" ADD VALUE 'SPORT_LEAGUE_SEASON';

-- AlterTable
ALTER TABLE "sport_league_seasons" ADD COLUMN "schedule_state" "PrismaSeasonScheduleState";

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "sport_league_season_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_participant_id", "sport_league_season_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_season_subject"
  CHECK (("fact"::text = 'SEASON_SCHEDULE_STATE') = ("sport_league_season_id" IS NOT NULL));

-- One standing override per fact and Season; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_season_key" ON "admin_overrides"("fact", "sport_league_season_id")
  WHERE "status" <> 'CLOSED' AND "sport_league_season_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_sport_league_season_id_fact_idx" ON "admin_overrides"("sport_league_season_id", "fact");

-- AddForeignKey: RESTRICT, as every override subject key: a Season's delete removes its overrides
-- first as a named step, so no delete loses an admin's value and its history by a cascade.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_league_season_id_fkey" FOREIGN KEY ("sport_league_season_id") REFERENCES "sport_league_seasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
