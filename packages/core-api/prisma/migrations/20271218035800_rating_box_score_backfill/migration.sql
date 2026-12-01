-- Slice 24.2 (#2029): the box score backfill of player rating windows. One job type joins the
-- enum; no table or row changes.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'BACKFILL_RATING_BOX_SCORES';
