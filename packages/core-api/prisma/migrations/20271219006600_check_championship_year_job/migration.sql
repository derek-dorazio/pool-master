-- #2922: the hourly championship year check queues one job per OPEN year past its settle date,
-- instead of checking and settling each year itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CHECK_CHAMPIONSHIP_YEAR';
