-- A championship year that has begun to close takes no change (#4017): the status it holds from the
-- year check that queues its leagues' year ends until every league has closed it.
ALTER TYPE "PrismaChampionshipYearStatus" ADD VALUE 'CLOSING' BEFORE 'SETTLED';

-- Why a result the feed sends late is not written: its championship year takes no change any more.
ALTER TYPE "PrismaProviderSyncFindingReason" ADD VALUE 'CHAMPIONSHIP_YEAR_CLOSED';

-- A squad with a row in a closed year or a crowned cup is never deleted alone: the squad delete
-- refuses it, and a league's delete removes its closed years and its cups before its squads.
ALTER TABLE "league_championship_year_standings" DROP CONSTRAINT "league_championship_year_standings_squad_id_fkey";
ALTER TABLE "league_championship_year_standings" ADD CONSTRAINT "league_championship_year_standings_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "league_championship_year_contest_finishes" DROP CONSTRAINT "league_championship_year_contest_finishes_squad_id_fkey";
ALTER TABLE "league_championship_year_contest_finishes" ADD CONSTRAINT "league_championship_year_contest_finishes_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "cup_standings" DROP CONSTRAINT "cup_standings_squad_id_fkey";
ALTER TABLE "cup_standings" ADD CONSTRAINT "cup_standings_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
