-- #3282 (epic #3280): a provider whose reads return loaded documents. The provider code
-- POOLMASTER (its row is seeded by the next migration: a new enum value cannot be used in the
-- transaction that adds it), what starts a provider's syncs, the connection columns as one
-- nullable group, and the table of loaded documents.

-- AlterEnum
ALTER TYPE "PrismaProviderCode" ADD VALUE 'POOLMASTER';

-- CreateEnum
CREATE TYPE "PrismaProviderSyncStart" AS ENUM ('SCHEDULED', 'ON_LOAD');

-- AlterTable: every provider so far is called on the tick's clock.
ALTER TABLE "providers" ADD COLUMN "sync_start" "PrismaProviderSyncStart" NOT NULL DEFAULT 'SCHEDULED';

-- AlterTable: the connection is one group, null for a provider the API never calls.
ALTER TABLE "providers"
  ALTER COLUMN "base_url" DROP NOT NULL,
  ALTER COLUMN "requests_per_minute" DROP NOT NULL,
  ALTER COLUMN "webhook_poll_minutes" DROP NOT NULL,
  ALTER COLUMN "webhook_round_poll_minutes" DROP NOT NULL;

-- The connection is whole or absent.
ALTER TABLE "providers" ADD CONSTRAINT "providers_connection_whole_check" CHECK (
  num_nulls("base_url", "requests_per_minute", "webhook_poll_minutes", "webhook_round_poll_minutes") IN (0, 4)
);

-- A provider synced on the clock is called, so it has a connection. ON_LOAD may have one or not.
ALTER TABLE "providers" ADD CONSTRAINT "providers_scheduled_has_connection_check" CHECK (
  "sync_start" <> 'SCHEDULED' OR "base_url" IS NOT NULL
);

-- Webhooks are taken only by a provider with a connection: a notified event is still polled at
-- the connection's safety-net pace.
ALTER TABLE "providers" ADD CONSTRAINT "providers_webhooks_need_connection_check" CHECK (
  NOT "webhooks_enabled" OR "base_url" IS NOT NULL
);

-- CreateTable
CREATE TABLE "provider_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider_league_id" UUID NOT NULL,
    "sync_kind" "PrismaProviderSyncKind" NOT NULL,
    "provider_season_id" VARCHAR(64),
    "event_read_id" VARCHAR(255),
    "shape_version" INTEGER NOT NULL,
    "document" JSONB NOT NULL,
    "loaded_by_user_id" UUID,
    "loaded_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_documents_pkey" PRIMARY KEY ("id")
);

-- Each kind has its scope: a Season for EVENTS and ROSTER, an event for the rest.
ALTER TABLE "provider_documents" ADD CONSTRAINT "provider_documents_scope_check" CHECK (
  ("sync_kind" IN ('EVENTS', 'ROSTER') AND "provider_season_id" IS NOT NULL AND "event_read_id" IS NULL)
  OR ("sync_kind" IN ('FIELD', 'SCORES', 'BOX_SCORES') AND "event_read_id" IS NOT NULL AND "provider_season_id" IS NULL)
);

-- CreateIndex
CREATE INDEX "provider_documents_newest_idx" ON "provider_documents"("provider_league_id", "sync_kind", "provider_season_id", "event_read_id", "loaded_at" DESC, "id" DESC);

-- A user's delete nulls the loader of their documents by this index, never by a scan.
CREATE INDEX "provider_documents_loaded_by_user_idx" ON "provider_documents"("loaded_by_user_id");

-- AddForeignKey
ALTER TABLE "provider_documents" ADD CONSTRAINT "provider_documents_provider_league_id_fkey" FOREIGN KEY ("provider_league_id") REFERENCES "provider_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_documents" ADD CONSTRAINT "provider_documents_loaded_by_user_id_fkey" FOREIGN KEY ("loaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
