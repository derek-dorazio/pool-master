-- #2851: the member joined sweep queues one job per league with a busy day's joins to tell,
-- instead of sending every league's email itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'LEAGUE_MEMBER_JOINED_EMAILS';
