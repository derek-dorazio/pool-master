-- Jobs and sync runs gain a third end, "completed with item errors" (#4476, #4491): the run
-- finished, at least one item was done and at least one was not. A status its owner writes (the
-- job runner, the sync run ledger), with a count beside it that no reader decides from.

ALTER TYPE "PrismaBackgroundJobStatus" ADD VALUE 'COMPLETED_WITH_ITEM_ERRORS' AFTER 'SUCCEEDED';
ALTER TYPE "PrismaProviderSyncRunStatus" ADD VALUE 'COMPLETED_WITH_ITEM_ERRORS' AFTER 'COMPLETED';

-- Why a job FAILED though its source answered: it took items and not one was done.
ALTER TYPE "PrismaJobErrorType" ADD VALUE 'NO_ITEM_DONE' BEFORE 'OTHER';

-- How many of a job's items were not done on its latest try. The items are on its result.
ALTER TABLE "background_jobs" ADD COLUMN "item_error_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_item_error_count_check CHECK (item_error_count >= 0);

-- A job in the new end is finished, so it has its finish time as the other two ends do. The status
-- is compared as text: a value added in this transaction cannot be used as an enum value in it.
ALTER TABLE background_jobs DROP CONSTRAINT background_jobs_completed_when_finished;
ALTER TABLE background_jobs ADD CONSTRAINT background_jobs_completed_when_finished CHECK ((((status)::text <> ALL (ARRAY['SUCCEEDED'::text, 'COMPLETED_WITH_ITEM_ERRORS'::text, 'FAILED'::text])) OR (completed_at IS NOT NULL)));
