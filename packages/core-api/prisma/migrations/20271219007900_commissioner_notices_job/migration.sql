-- #2850: the commissioner notices sweep queues one job per league due a notice, instead of
-- sending every league's notices itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'LEAGUE_COMMISSIONER_NOTICES';
