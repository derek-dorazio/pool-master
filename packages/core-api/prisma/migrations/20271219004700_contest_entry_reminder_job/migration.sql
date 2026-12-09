-- #2848: the entry reminder sweep queues one job per contest whose check has come, instead of
-- working out every contest's reminders itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CONTEST_ENTRY_REMINDERS';
