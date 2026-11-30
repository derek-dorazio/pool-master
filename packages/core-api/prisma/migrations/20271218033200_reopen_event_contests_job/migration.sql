-- #2015 (league model 16 part C): a live contest whose cutoff moves back past now goes back to OPEN,
-- by a job queued when a Season slot or the event itself is rescheduled later.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE IF NOT EXISTS 'REOPEN_EVENT_CONTESTS';
