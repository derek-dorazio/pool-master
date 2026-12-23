-- #3646: a league join queues the joiner's welcome email as a job of its own, in the join's
-- transaction, instead of sending it inside the join and swallowing a failure.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'LEAGUE_JOIN_SUCCESS_EMAIL' AFTER 'LEAGUE_MEMBER_JOINED_EMAIL';
