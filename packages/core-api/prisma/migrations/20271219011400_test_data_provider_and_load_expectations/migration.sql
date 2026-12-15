-- #3282 part (ii) (epic #3280): the TEST_DATA provider code (its row is made through the API where
-- the environment allows test data, never here), whether a provider names our own keys, the
-- expected gap between a provider league's loads, and the finding raised when it is exceeded.

-- AlterEnum
ALTER TYPE "PrismaProviderCode" ADD VALUE 'TEST_DATA';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'PROVIDER_LOAD_OVERDUE';

-- AlterTable: a licensed feed names its own values.
ALTER TABLE "providers" ADD COLUMN "names_our_keys" BOOLEAN NOT NULL DEFAULT false;

-- The PoolMaster provider's documents name slots, positions, conferences, divisions and seed
-- groups by our own keys and codes.
UPDATE "providers" SET "names_our_keys" = true WHERE "code" = 'POOLMASTER';

-- CreateTable
CREATE TABLE "provider_league_sync_expectations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider_league_id" UUID NOT NULL,
    "sync_kind" "PrismaProviderSyncKind" NOT NULL,
    "expected_gap_minutes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_league_sync_expectations_pkey" PRIMARY KEY ("id")
);

-- A gap is from a minute to thirty days (PROVIDER_LOAD_GAP_MINUTES_RANGE).
ALTER TABLE "provider_league_sync_expectations" ADD CONSTRAINT "provider_league_sync_expectations_gap_check" CHECK ("expected_gap_minutes" BETWEEN 1 AND 43200);

-- CreateIndex
CREATE UNIQUE INDEX "provider_league_sync_expectations_league_kind_key" ON "provider_league_sync_expectations"("provider_league_id", "sync_kind");

-- AddForeignKey
ALTER TABLE "provider_league_sync_expectations" ADD CONSTRAINT "provider_league_sync_expectations_provider_league_id_fkey" FOREIGN KEY ("provider_league_id") REFERENCES "provider_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An overdue load names its sync kind as a failed sync does: the finding is one per league and
-- sync kind. Compared as text, so the value added above is not used as an enum value here.
ALTER TABLE "provider_sync_findings" DROP CONSTRAINT provider_sync_findings_sync_kind_check;
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT provider_sync_findings_sync_kind_check CHECK ((((kind)::text = ANY (ARRAY['SYNC_FAILED'::text, 'PROVIDER_LOAD_OVERDUE'::text])) = (sync_kind IS NOT NULL)));
