-- Slice 14 part 3 (#2013): a root admin sets a Season slot's status by hand; the slot keeps when and
-- who, cleared once its Matches move it on their own. Who is kept as a user id, set null if the
-- user is deleted.
-- AlterTable
ALTER TABLE "sport_league_season_competition_slots" ADD COLUMN     "status_set_at" TIMESTAMPTZ,
ADD COLUMN     "status_set_by_user_id" UUID;

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slots_status_set_by_idx" ON "sport_league_season_competition_slots"("status_set_by_user_id");

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_status_set_by_user_i_fkey" FOREIGN KEY ("status_set_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

