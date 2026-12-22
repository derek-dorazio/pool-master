-- A finding about a root admin's override is about the override, not a feed (#3349): a provider
-- switch never closes it, and its subject is its kind and its override alone. A reader that shows
-- a provider for one takes it from the sync run that last met the override.

-- One row per kind and override: an open one first, else the most recently seen.
DELETE FROM "provider_sync_findings" AS finding
USING (
  SELECT "id", row_number() OVER (PARTITION BY "kind", "admin_override_id" ORDER BY ("status" = 'OPEN') DESC, "last_seen_at" DESC, "id") AS place
  FROM "provider_sync_findings"
  WHERE "kind" IN ('FEED_DISAGREES_WITH_OVERRIDE', 'ADMIN_FILL_REPLACED')
) AS ranked
WHERE finding."id" = ranked."id" AND ranked.place > 1;

UPDATE "provider_sync_findings" SET "provider_id" = NULL
WHERE "kind" IN ('FEED_DISAGREES_WITH_OVERRIDE', 'ADMIN_FILL_REPLACED') AND "provider_id" IS NOT NULL;

-- These kinds name their override and no provider.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_override_kind_check"
  CHECK ("kind" NOT IN ('FEED_DISAGREES_WITH_OVERRIDE', 'ADMIN_FILL_REPLACED') OR ("provider_id" IS NULL AND "admin_override_id" IS NOT NULL));

-- One finding of a kind per override.
CREATE UNIQUE INDEX "provider_sync_findings_one_per_override" ON "provider_sync_findings"("kind", "admin_override_id") WHERE "admin_override_id" IS NOT NULL;
