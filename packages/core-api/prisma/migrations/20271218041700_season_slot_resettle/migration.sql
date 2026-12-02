-- 18.B: a root admin's Re-settle of a Season slot. Its record (one row per Re-settle, one per
-- contest it settles again), its two jobs and the "Results corrected" email. Additive.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RESETTLE_SLOT_CONTESTS';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RESETTLE_CONTEST';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CONTEST_RESULTS_CORRECTED_EMAILS';

-- AlterEnum
ALTER TYPE "PrismaEmailTemplateKey" ADD VALUE 'CONTEST_RESULTS_CORRECTED';

-- CreateTable
CREATE TABLE "season_slot_resettles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_slot_id" UUID NOT NULL,
    "resettled_by_user_id" UUID,
    "resettled_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "season_slot_resettles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "season_slot_resettle_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_slot_resettle_id" UUID NOT NULL,
    "contest_id" UUID NOT NULL,
    "settled_at" TIMESTAMPTZ,

    CONSTRAINT "season_slot_resettle_contests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "season_slot_resettles_season_slot_id_idx" ON "season_slot_resettles"("season_slot_id");

-- CreateIndex
CREATE INDEX "season_slot_resettles_resettled_by_user_id_idx" ON "season_slot_resettles"("resettled_by_user_id");

-- CreateIndex
CREATE INDEX "season_slot_resettle_contests_contest_id_idx" ON "season_slot_resettle_contests"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "season_slot_resettle_contests_season_slot_resettle_id_conte_key" ON "season_slot_resettle_contests"("season_slot_resettle_id", "contest_id");

-- AddForeignKey
ALTER TABLE "season_slot_resettles" ADD CONSTRAINT "season_slot_resettles_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "season_slot_resettles" ADD CONSTRAINT "season_slot_resettles_resettled_by_user_id_fkey" FOREIGN KEY ("resettled_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "season_slot_resettle_contests" ADD CONSTRAINT "season_slot_resettle_contests_season_slot_resettle_id_fkey" FOREIGN KEY ("season_slot_resettle_id") REFERENCES "season_slot_resettles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "season_slot_resettle_contests" ADD CONSTRAINT "season_slot_resettle_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

