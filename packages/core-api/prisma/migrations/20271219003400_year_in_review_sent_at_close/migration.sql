-- #2666 part 3b: the year in review goes out by itself when a league's championship year closes
-- (a YEAR_IN_REVIEW_EMAILS job the close queues), so the commissioner's send record is dropped.
-- Each email's outbox subject (league, year, person) is what keeps it to one per owner.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'YEAR_IN_REVIEW_EMAILS' AFTER 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR';

-- DropForeignKey
ALTER TABLE "league_year_reviews" DROP CONSTRAINT "league_year_reviews_league_id_fkey";

-- DropForeignKey
ALTER TABLE "league_year_reviews" DROP CONSTRAINT "league_year_reviews_sent_by_user_id_fkey";

-- DropTable
DROP TABLE "league_year_reviews";
