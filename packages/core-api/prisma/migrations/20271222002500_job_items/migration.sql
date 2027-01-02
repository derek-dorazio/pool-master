-- Job items (#4476, #4552): a job whose work is a set of subjects lists them once, and each is a
-- row with its own transaction, tries, result and error. The job ends from its own items, written
-- only by the job runner at the job's close.

CREATE TYPE "PrismaBackgroundJobStep" AS ENUM ('LIST', 'ITEMS', 'CLOSE');

CREATE TYPE "PrismaJobItemStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

ALTER TABLE "background_jobs"
  ADD COLUMN "step" "PrismaBackgroundJobStep",
  ADD COLUMN "item_count" INTEGER;

-- A job waiting on its items is RUNNING at step ITEMS and holds no lease: no task is running it,
-- its items are. Every other RUNNING job holds a lease, as before.
ALTER TABLE "background_jobs" DROP CONSTRAINT "background_jobs_leased_when_running";
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_leased_when_running" CHECK (
  ("step" = 'ITEMS' AND "status" = 'RUNNING' AND "lease_until" IS NULL)
  OR ("step" IS DISTINCT FROM 'ITEMS' AND ("status" <> 'RUNNING' OR "lease_until" IS NOT NULL))
);
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_item_count_check" CHECK (
  "item_count" IS NULL OR ("item_count" >= 0 AND "step" IN ('ITEMS', 'CLOSE'))
);

CREATE TABLE "job_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "job_id" UUID NOT NULL,
    "subject_kind" "PrismaBackgroundJobSubjectKind",
    "subject_id" UUID,
    "code" VARCHAR(100),
    "name" VARCHAR(300) NOT NULL,
    "status" "PrismaJobItemStatus" NOT NULL DEFAULT 'QUEUED',
    "run_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_until" TIMESTAMPTZ,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "changed_count" INTEGER,
    "error_type" "PrismaJobErrorType",
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "job_items_job_id_subject_id_key" ON "job_items"("job_id", "subject_id");

CREATE UNIQUE INDEX "job_items_job_id_code_key" ON "job_items"("job_id", "code");

CREATE INDEX "job_items_job_id_status_idx" ON "job_items"("job_id", "status");

CREATE INDEX "job_items_status_run_at_idx" ON "job_items"("status", "run_at");

CREATE INDEX "job_items_status_lease_until_idx" ON "job_items"("status", "lease_until");

ALTER TABLE "job_items" ADD CONSTRAINT "job_items_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "background_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An item is about a row (kind and id) or one of a fixed set (code): exactly one.
ALTER TABLE "job_items" ADD CONSTRAINT "job_items_subject_check" CHECK (
  ("subject_kind" IS NULL) = ("subject_id" IS NULL) AND ("subject_id" IS NULL) <> ("code" IS NULL)
);
ALTER TABLE "job_items" ADD CONSTRAINT "job_items_leased_when_running" CHECK ("status" <> 'RUNNING' OR "lease_until" IS NOT NULL);
ALTER TABLE "job_items" ADD CONSTRAINT "job_items_completed_when_finished" CHECK (
  ("status" IN ('SUCCEEDED', 'FAILED')) = ("completed_at" IS NOT NULL)
);
ALTER TABLE "job_items" ADD CONSTRAINT "job_items_attempts_check" CHECK ("attempts" >= 0);

-- A slot settle queued, running or failed before this migration has no step and would never
-- list, when it runs or is run again: it starts at its list, as one queued after does. One that
-- succeeded keeps none.
UPDATE "background_jobs" SET "step" = 'LIST' WHERE "type" = 'SETTLE_SLOT_CONTESTS' AND "status" IN ('QUEUED', 'RUNNING', 'FAILED');

-- The per-contest settle job retires (#4552): a slot's settle is one job with an item per contest.
-- Its rows go with it; a contest one of them had not settled is settled by a Re-settle of its slot.
DELETE FROM "background_jobs" WHERE "type" = 'SETTLE_CONTEST';

-- Postgres drops no enum value, so the type is rebuilt from the values it holds now, less the one.
-- Read from the database, not listed here, so other changes to the job types apply in either order.
DO $$
DECLARE
  kept text;
BEGIN
  SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) INTO kept
  FROM pg_enum
  WHERE enumtypid = '"PrismaBackgroundJobType"'::regtype AND enumlabel <> 'SETTLE_CONTEST';

  ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
  EXECUTE format('CREATE TYPE "PrismaBackgroundJobType" AS ENUM (%s)', kept);
  ALTER TABLE "background_jobs"
    ALTER COLUMN "type" TYPE "PrismaBackgroundJobType" USING ("type"::text::"PrismaBackgroundJobType");
  DROP TYPE "PrismaBackgroundJobType_old";
END $$;
