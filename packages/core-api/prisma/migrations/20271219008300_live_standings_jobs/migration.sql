-- #2849: a write of an event's results queues the event's live standings job, which queues one job
-- per live contest on it, instead of a five-minute sweep reading every live contest.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'SPORT_EVENT_LIVE_STANDINGS';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CONTEST_LIVE_STANDINGS';
