-- Slice 10h.2c.4 (#2182): whether a provider league sends its postseason's seeds. A root admin
-- loads the seeds of a league whose provider sends them into the Season's bracket seats; nothing
-- seeds a seat on its own. A fact about the provider's data, so it is a column of the provider's
-- league row, read by every sport league mapped to it.

-- CreateEnum
CREATE TYPE "PrismaProviderPlayoffSeeds" AS ENUM ('SENT', 'NOT_SENT');

-- AlterTable: every league starts NOT_SENT; the default goes once each row has its value.
ALTER TABLE "provider_leagues" ADD COLUMN "playoff_seeds" "PrismaProviderPlayoffSeeds" NOT NULL DEFAULT 'NOT_SENT';
ALTER TABLE "provider_leagues" ALTER COLUMN "playoff_seeds" DROP DEFAULT;

-- BALLDONTLIE's NFL and WNBA standings send `playoff_seed`.
UPDATE "provider_leagues"
SET "playoff_seeds" = 'SENT', "updated_at" = CURRENT_TIMESTAMP
WHERE "provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
  AND "code" IN ('nfl', 'wnba');
