-- #3969: settlement saves what the pick and the entry own, so no read works it out again from the
-- games' scores: each pick's result, points and the team it stood for, the value a slot's
-- tiebreaker guesses ranked against and the games it counted, the correct pick count of each
-- standing, survivor's own week and season outputs and a bracket's champion pick in child rows of
-- the standings. Only the settle step writes them; a Re-settle writes them again.
-- No backfill: there is no production data, and QA is rebuilt.

-- CreateEnum
CREATE TYPE "PrismaSettledPickResult" AS ENUM ('CORRECT', 'BUSTED', 'PUSH');

-- CreateEnum
CREATE TYPE "PrismaSettledSurvivorWeekOutcome" AS ENUM ('SURVIVED', 'LIFE_LOST', 'ELIMINATED');

-- CreateEnum
CREATE TYPE "PrismaSurvivorWeekCause" AS ENUM ('PICK', 'NO_PICK');

-- AlterTable
ALTER TABLE "contest_entry_round_match_predictions" ADD COLUMN     "settled_points" INTEGER,
ADD COLUMN     "settled_result" "PrismaSettledPickResult",
ADD COLUMN     "settled_sport_event_participant_id" UUID;

-- AlterTable
ALTER TABLE "contest_entry_slot_standings" ADD COLUMN     "correct_pick_count" INTEGER;

-- AlterTable
ALTER TABLE "contest_entry_standings" ADD COLUMN     "correct_pick_count" INTEGER;

-- AlterTable
ALTER TABLE "contest_season_slots" ADD COLUMN     "counted_game_count" INTEGER,
ADD COLUMN     "tiebreaker_actual" INTEGER;

-- CreateTable
CREATE TABLE "contest_entry_bracket_standings" (
    "contest_entry_standing_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "champion_prediction_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_bracket_standings_pkey" PRIMARY KEY ("contest_entry_standing_id")
);

-- CreateTable
CREATE TABLE "contest_entry_survivor_standings" (
    "contest_entry_standing_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "weeks_survived" INTEGER NOT NULL,
    "out_contest_season_slot_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_survivor_standings_pkey" PRIMARY KEY ("contest_entry_standing_id")
);

-- CreateTable
CREATE TABLE "contest_entry_slot_survivor_standings" (
    "contest_entry_slot_standing_id" UUID NOT NULL,
    "outcome" "PrismaSettledSurvivorWeekOutcome" NOT NULL,
    "cause" "PrismaSurvivorWeekCause" NOT NULL,
    "lives_lost" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slot_survivor_standings_pkey" PRIMARY KEY ("contest_entry_slot_standing_id")
);

-- CreateIndex
CREATE INDEX "contest_entry_bracket_standings_contest_id_idx" ON "contest_entry_bracket_standings"("contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_bracket_standings_champion_prediction_id_idx" ON "contest_entry_bracket_standings"("champion_prediction_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_bracket_standings_contest_entry_standing_id_c_key" ON "contest_entry_bracket_standings"("contest_entry_standing_id", "contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_survivor_standings_contest_id_out_contest_sea_idx" ON "contest_entry_survivor_standings"("contest_id", "out_contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_survivor_standings_contest_entry_standing_id__key" ON "contest_entry_survivor_standings"("contest_entry_standing_id", "contest_id");

-- CreateIndex
CREATE INDEX "contest_entry_round_match_predictions_settled_sport_event_p_idx" ON "contest_entry_round_match_predictions"("settled_sport_event_participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_standings_id_contest_id_key" ON "contest_entry_standings"("id", "contest_id");

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_settled_sport_event__fkey" FOREIGN KEY ("settled_sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_bracket_standings" ADD CONSTRAINT "contest_entry_bracket_standings_standing_fkey" FOREIGN KEY ("contest_entry_standing_id", "contest_id") REFERENCES "contest_entry_standings"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_bracket_standings" ADD CONSTRAINT "contest_entry_bracket_standings_champion_prediction_id_fkey" FOREIGN KEY ("champion_prediction_id") REFERENCES "contest_entry_round_match_predictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_survivor_standings" ADD CONSTRAINT "contest_entry_survivor_standings_standing_fkey" FOREIGN KEY ("contest_entry_standing_id", "contest_id") REFERENCES "contest_entry_standings"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_survivor_standings" ADD CONSTRAINT "contest_entry_survivor_standings_out_week_fkey" FOREIGN KEY ("contest_id", "out_contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_survivor_standings" ADD CONSTRAINT "contest_entry_slot_survivor_standings_contest_entry_slot_s_fkey" FOREIGN KEY ("contest_entry_slot_standing_id") REFERENCES "contest_entry_slot_standings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A settled pick has its settled team, and the team only with a result; points only with a result.
ALTER TABLE "contest_entry_round_match_predictions"
  ADD CONSTRAINT "contest_entry_round_match_predictions_settled_team_check"
    CHECK ((settled_result IS NULL) = (settled_sport_event_participant_id IS NULL)),
  ADD CONSTRAINT "contest_entry_round_match_predictions_settled_points_check"
    CHECK (settled_points IS NULL OR settled_result IS NOT NULL);
