-- #3069: independent items in a job are one job each. A contest's live standings check queues one
-- job per standings email due, and a league's commissioner notices job one job per notice, so an
-- email that fails retries alone and never holds back the rest.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CONTEST_STANDINGS_MOMENT';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'LEAGUE_COMMISSIONER_NOTICE';
