-- #3150: the league events sync queues one job per event whose held-back start settled, which tells
-- that event's members the start, instead of telling every such event in the sync's own run.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'TELL_SETTLED_EVENT_START';
