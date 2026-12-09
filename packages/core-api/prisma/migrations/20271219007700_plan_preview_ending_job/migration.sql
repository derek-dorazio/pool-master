-- #2852: the Premium preview notices sweep queues one job per league due a reminder, instead of
-- sending every league's reminder itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'LEAGUE_PLAN_PREVIEW_ENDING_EMAILS';
