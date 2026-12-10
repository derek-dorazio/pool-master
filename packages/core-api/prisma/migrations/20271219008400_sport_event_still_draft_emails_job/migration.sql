-- #2917: the draft event notices sweep queues one job per draft event due its warning, instead of
-- telling the root admins about every draft itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'SPORT_EVENT_STILL_DRAFT_EMAILS';
