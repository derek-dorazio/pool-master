-- #2666 part 2: a championship year settles on its own after its settle date (the hourly year check),
-- and a league's year end writes its final standings. The two event triggers and the Season close job retire.

-- The retired Season close job: a waiting or finished row of it has nothing left to run.
DELETE FROM "background_jobs" WHERE "type" = 'CLOSE_SEASON_CHAMPIONSHIP_YEARS';

-- CreateEnum
CREATE TYPE "PrismaChampionshipYearStatus" AS ENUM ('OPEN', 'SETTLED');

-- AlterEnum
-- The surviving values in the order the database already holds them, so a sort by type stays as it was.
CREATE TYPE "PrismaBackgroundJobType_new" AS ENUM ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'SETTLE_GAME_CONTESTS', 'REBUILD_LEADERBOARDS', 'CONTEST_REOPENED_EMAILS', 'SYNC_LEAGUE_EVENTS', 'RELEASE_SPORT_EVENT', 'SYNC_EVENT_GAMES_AND_TIERS', 'ACTIVATE_EVENT_CONTESTS', 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS', 'SYNC_LEAGUE_ROSTER', 'REFRESH_SLOT_STATUS', 'REFRESH_EVENT_STATUS', 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', 'REOPEN_EVENT_CONTESTS', 'SCORE_GAME_PLAYERS', 'SYNC_EVENT_BOX_SCORES', 'RATE_LEAGUE_PLAYERS', 'VOID_UNPLAYED_GAME_PICKS', 'BACKFILL_RATING_BOX_SCORES', 'SETTLE_SLOT_CONTESTS', 'SETTLE_CONTEST', 'RECHECK_EVENT_REMINDERS', 'RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS', 'CONTEST_RESULTS_CORRECTED_EMAILS', 'REFRESH_SEASON_COMPETITION_STATUS', 'REFRESH_SEASON_PHASE_STATUS', 'BUILD_PLAYER_TIER_SETS', 'CROWN_DUE_CUPS', 'FLAG_CROWNED_CUP_CORRECTION', 'REMAP_PROVIDER', 'DRAW_SQUARES_BOARD', 'RECHECK_ALL_REMINDERS');
ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType_new" USING ("type"::text::"PrismaBackgroundJobType_new");
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
ALTER TYPE "PrismaBackgroundJobType_new" RENAME TO "PrismaBackgroundJobType";
DROP TYPE "public"."PrismaBackgroundJobType_old";

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST';

-- AlterTable
ALTER TABLE "championship_years" ADD COLUMN     "settled_at" TIMESTAMPTZ,
ADD COLUMN     "status" "PrismaChampionshipYearStatus" NOT NULL DEFAULT 'OPEN';

-- CreateTable
CREATE TABLE "league_championship_year_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "display_position" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_standings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "league_championship_year_standings_squad_id_idx" ON "league_championship_year_standings"("squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_standings_league_championship_year_key" ON "league_championship_year_standings"("league_championship_year_id", "squad_id");

-- AddForeignKey
ALTER TABLE "league_championship_year_standings" ADD CONSTRAINT "league_championship_year_standings_league_championship_yea_fkey" FOREIGN KEY ("league_championship_year_id") REFERENCES "league_championship_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_standings" ADD CONSTRAINT "league_championship_year_standings_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CreateIndex
CREATE INDEX "contests_championship_year_status_idx" ON "contests"("championship_year", "status");
