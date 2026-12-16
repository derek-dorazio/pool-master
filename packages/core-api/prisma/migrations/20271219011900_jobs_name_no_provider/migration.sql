-- #3383: a job names no provider. Whether a job is a provider sync is a property of its type
-- (BACKGROUND_JOB_IS_PROVIDER_SYNC); the ratings backfill gives way to any due provider sync.
DROP INDEX "background_jobs_provider_id_idx";
ALTER TABLE "background_jobs" DROP CONSTRAINT "background_jobs_provider_id_fkey";
ALTER TABLE "background_jobs" DROP COLUMN "provider_id";
