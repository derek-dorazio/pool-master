-- #3970: settlement saves how each roster pick settled, so no board works it out again from the
-- event's results: whether it counted, and the value it was scored at. A pick of a field row has
-- one result; a whole-Season contest's Season-team pick has one in each covered event. Each row
-- hangs on the slot standing it was settled with, and only the settle step writes it; a Re-settle
-- of the slot writes it again. No backfill: there is no production data, and QA is rebuilt.

-- CreateEnum
CREATE TYPE "PrismaRosterPickResult" AS ENUM ('COUNTED', 'DROPPED', 'NOT_SCORED');

-- CreateTable
CREATE TABLE "contest_entry_pick_results" (
    "contest_entry_pick_id" UUID NOT NULL,
    "contest_entry_slot_standing_id" UUID NOT NULL,
    "result" "PrismaRosterPickResult" NOT NULL,
    "scored_value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_pick_results_pkey" PRIMARY KEY ("contest_entry_pick_id")
);

-- CreateTable
CREATE TABLE "contest_entry_season_team_pick_results" (
    "contest_entry_season_team_pick_id" UUID NOT NULL,
    "contest_entry_slot_standing_id" UUID NOT NULL,
    "result" "PrismaRosterPickResult" NOT NULL,
    "scored_value" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_season_team_pick_results_pkey" PRIMARY KEY ("contest_entry_season_team_pick_id","contest_entry_slot_standing_id")
);

-- CreateIndex
CREATE INDEX "contest_entry_pick_results_contest_entry_slot_standing_id_idx" ON "contest_entry_pick_results"("contest_entry_slot_standing_id");

-- CreateIndex
CREATE INDEX "contest_entry_season_team_pick_results_contest_entry_slot_s_idx" ON "contest_entry_season_team_pick_results"("contest_entry_slot_standing_id");

-- AddForeignKey
ALTER TABLE "contest_entry_pick_results" ADD CONSTRAINT "contest_entry_pick_results_contest_entry_pick_id_fkey" FOREIGN KEY ("contest_entry_pick_id") REFERENCES "contest_entry_picks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_pick_results" ADD CONSTRAINT "contest_entry_pick_results_contest_entry_slot_standing_id_fkey" FOREIGN KEY ("contest_entry_slot_standing_id") REFERENCES "contest_entry_slot_standings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_season_team_pick_results" ADD CONSTRAINT "contest_entry_season_team_pick_results_contest_entry_seaso_fkey" FOREIGN KEY ("contest_entry_season_team_pick_id") REFERENCES "contest_entry_season_team_picks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_season_team_pick_results" ADD CONSTRAINT "contest_entry_season_team_pick_results_contest_entry_slot__fkey" FOREIGN KEY ("contest_entry_slot_standing_id") REFERENCES "contest_entry_slot_standings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A pick has a scored value exactly when it was scored.
ALTER TABLE "contest_entry_pick_results"
  ADD CONSTRAINT "contest_entry_pick_results_scored_value_check"
    CHECK ((result = 'NOT_SCORED') = (scored_value IS NULL));

ALTER TABLE "contest_entry_season_team_pick_results"
  ADD CONSTRAINT "contest_entry_season_team_pick_results_scored_value_check"
    CHECK ((result = 'NOT_SCORED') = (scored_value IS NULL));
