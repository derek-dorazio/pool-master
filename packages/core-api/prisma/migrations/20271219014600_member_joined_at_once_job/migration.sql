-- #3446: a join queues its at-once "New member joined" email as a job of its own, in the join's
-- transaction, instead of sending it inside the join and swallowing a failure.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'LEAGUE_MEMBER_JOINED_EMAIL' AFTER 'LEAGUE_MEMBER_JOINED_EMAILS';
