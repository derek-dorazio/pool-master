-- #2916: the void of an event's unplayed game picks queues one job per contest it voided in, which
-- sends that contest's weeks the void left short back to draft, instead of reopening every
-- contest's weeks in the one event job.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'REOPEN_VOIDED_ENTRY_WEEKS';
