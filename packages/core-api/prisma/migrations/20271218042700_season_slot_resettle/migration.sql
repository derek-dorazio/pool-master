-- 18.B: a root admin's Re-settle of a Season slot. When each contest was settled and last
-- re-settled, the Re-settle's three jobs and the "Results corrected" email. Additive.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RESETTLE_SLOT_CONTESTS';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RESETTLE_CONTEST';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CLOSE_RESETTLED_SLOT_FINDINGS';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CONTEST_RESULTS_CORRECTED_EMAILS';

-- AlterEnum
ALTER TYPE "PrismaEmailTemplateKey" ADD VALUE 'CONTEST_RESULTS_CORRECTED';

-- AlterTable
ALTER TABLE "contests" ADD COLUMN "settled_at" TIMESTAMPTZ,
ADD COLUMN "resettled_at" TIMESTAMPTZ;
