-- A job that failed for good and needs a root admin shows on Findings (#3309): a FAILED job can be
-- CLOSED by a root admin, who and when kept on the row, and each job keeps what its work is about
-- (a typed subject from its payload), so a newer success of the same subject is found.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobStatus" ADD VALUE 'CLOSED';

-- CreateEnum
CREATE TYPE "PrismaBackgroundJobSubjectKind" AS ENUM ('CONTEST', 'SEASON_SLOT', 'SPORT_EVENT', 'SPORT_LEAGUE', 'GAME', 'CUP');

-- AlterTable
ALTER TABLE "background_jobs" ADD COLUMN     "closed_at" TIMESTAMPTZ,
ADD COLUMN     "closed_by_user_id" UUID,
ADD COLUMN     "subject_id" UUID,
ADD COLUMN     "subject_kind" "PrismaBackgroundJobSubjectKind";

-- A subject is its kind and its id together, or neither.
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_subject_check" CHECK (("subject_kind" IS NULL) = ("subject_id" IS NULL));

-- A closed job, and only a closed one, says when it was closed. Compared as text: the new enum
-- value cannot be used in the transaction that adds it.
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_closed_at_check" CHECK (("status"::text = 'CLOSED') = ("closed_at" IS NOT NULL));

-- CreateIndex
CREATE INDEX "background_jobs_closed_by_user_id_idx" ON "background_jobs"("closed_by_user_id");

-- CreateIndex
CREATE INDEX "background_jobs_subject_kind_subject_id_type_status_idx" ON "background_jobs"("subject_kind", "subject_id", "type", "status");

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
