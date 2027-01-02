-- A sync run that could not use some of the rows its provider sent raises a finding of its own (#4494).
-- Like SYNC_FAILED, it is about one sync kind, so it must name one.

ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SYNC_ROWS_FAILED';

-- The kind is compared as text: a value added in this transaction cannot be used as the enum yet.
ALTER TABLE "provider_sync_findings" DROP CONSTRAINT "provider_sync_findings_sync_kind_check";
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sync_kind_check"
  CHECK (("kind"::text IN ('SYNC_FAILED', 'SYNC_ROWS_FAILED', 'PROVIDER_LOAD_OVERDUE')) = ("sync_kind" IS NOT NULL));
