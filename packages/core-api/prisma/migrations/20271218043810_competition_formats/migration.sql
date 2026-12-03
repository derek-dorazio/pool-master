-- #2430: how an event is decided, as its provider's feed names it, and the formats each sport
-- league's provider scores (inclusion only). An event whose feed names a format its provider does
-- not score is neither offered by the events sync nor released: a team stroke play tournament
-- (the Zurich Classic) on a provider that scores golfers one by one.
--
-- 1. The format enum, the event's format and the scored formats table.
-- 2. The finding a sync raises for a listed event whose format is not scored, and the ready check
--    that holds the release of one.
-- 3. Every provider mapping whose feed names a format scores individual stroke play: BALLDONTLIE's
--    PGA TOUR league ('pga') is the one feed that sends a format today.

-- CreateEnum
CREATE TYPE "PrismaCompetitionFormat" AS ENUM ('INDIVIDUAL_SCORE', 'INDIVIDUAL_MATCH', 'TEAM_SCORE', 'TEAM_MATCH', 'OTHER');

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_FORMAT_NOT_SCORED';

-- AlterEnum
ALTER TYPE "PrismaReleaseCheckKey" ADD VALUE 'FORMAT_SCORED';

-- AlterTable
ALTER TABLE "sport_events" ADD COLUMN "format" "PrismaCompetitionFormat";

-- CreateTable
CREATE TABLE "sport_league_provider_mapping_scored_formats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "format" "PrismaCompetitionFormat" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_provider_mapping_scored_formats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "provider_scored_formats_provider_mapping_idx" ON "sport_league_provider_mapping_scored_formats"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_scored_formats_value_key" ON "sport_league_provider_mapping_scored_formats"("sport_league_provider_mapping_id", "format");

-- AddForeignKey
ALTER TABLE "sport_league_provider_mapping_scored_formats" ADD CONSTRAINT "provider_scored_formats_provider_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every mapping to a provider league whose feed names a format: BALLDONTLIE's 'pga'.
INSERT INTO "sport_league_provider_mapping_scored_formats" ("sport_league_id", "sport_league_provider_mapping_id", "format", "updated_at")
SELECT m."sport_league_id", m."id", 'INDIVIDUAL_SCORE', now()
FROM "sport_league_provider_mappings" m
JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id"
WHERE pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11' AND pl."code" = 'pga';
