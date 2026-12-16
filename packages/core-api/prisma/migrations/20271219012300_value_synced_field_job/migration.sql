-- #3061: a field sync writes its games in its own unit of work, so the job it writes with the field
-- only tiers and prices it. The job type is renamed to that one question. A job already queued
-- under the old name keeps running under the new one: its payload's old keys (the provider's ids
-- and games) are dropped when the runner parses it, and it values the field as it stands. Its
-- dedupe key is renamed with it, so a sync while it waits still queues no second job.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" RENAME VALUE 'SYNC_EVENT_GAMES_AND_TIERS' TO 'VALUE_SYNCED_FIELD';

UPDATE "background_jobs"
SET "dedupe_key" = 'VALUE_SYNCED_FIELD:' || substring("dedupe_key" FROM length('SYNC_EVENT_GAMES_AND_TIERS:') + 1)
WHERE "type" = 'VALUE_SYNCED_FIELD' AND "dedupe_key" LIKE 'SYNC_EVENT_GAMES_AND_TIERS:%';
