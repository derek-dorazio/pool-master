-- #1366: a root admin's change to the entry reminder hours queues one job that marks every open
-- and live contest due for the reminder sweep, so new hours earlier than those stored are sent.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RECHECK_ALL_REMINDERS';
