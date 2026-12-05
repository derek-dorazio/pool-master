-- #2095: a sync run's outcome is a code and an error message the web words, never a sentence the
-- server writes. The old one-line summary is mapped to a code where it said more than the status,
-- and a failed run's error is kept; then the summary column goes.

-- CreateEnum
CREATE TYPE "PrismaProviderSyncRunOutcomeCode" AS ENUM ('NOTHING_MAPPED', 'NO_PLAYER_STATS', 'INTERRUPTED');

-- AlterTable
ALTER TABLE "provider_sync_runs"
ADD COLUMN     "error_message" TEXT,
ADD COLUMN     "outcome_code" "PrismaProviderSyncRunOutcomeCode";

-- The summaries that said more than the status, as the syncs wrote them.
UPDATE "provider_sync_runs" SET "outcome_code" = 'INTERRUPTED'
WHERE "status" = 'FAILED' AND "summary" LIKE 'Interrupted:%';

UPDATE "provider_sync_runs" SET "outcome_code" = 'NO_PLAYER_STATS'
WHERE "status" = 'COMPLETED' AND "summary" LIKE '%plan has no player stats%';

UPDATE "provider_sync_runs" SET "outcome_code" = 'NOTHING_MAPPED'
WHERE "status" = 'COMPLETED' AND ("summary" LIKE '%so no roster was read.' OR "summary" LIKE '%events for no Season, since none is mapped%');

-- A failed run's error: what followed "Failed ...: " in its summary.
UPDATE "provider_sync_runs" SET "error_message" = regexp_replace("summary", '^Failed[^:]*: ', '')
WHERE "status" = 'FAILED' AND "outcome_code" IS NULL AND "summary" LIKE 'Failed%: %';

ALTER TABLE "provider_sync_runs" DROP COLUMN "summary";

-- Only a failed run has an error.
ALTER TABLE "provider_sync_runs"
ADD CONSTRAINT "provider_sync_runs_error_message_failed" CHECK ("error_message" IS NULL OR "status" = 'FAILED');
