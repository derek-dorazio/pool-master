-- No column uses this enum and no code names it.
DROP TYPE "PrismaParticipantFormTrend";

-- SEEDS_PRESENT is no longer a release check: every competition with a slot that pairs by seed has
-- bracket seats, so SEATS_FILLED is the one seed check. A held release's stored failed checks lose it.
UPDATE "sport_events"
SET "auto_release_failed_checks" = array_remove("auto_release_failed_checks", 'SEEDS_PRESENT')
WHERE 'SEEDS_PRESENT' = ANY("auto_release_failed_checks");

ALTER TYPE "PrismaReleaseCheckKey" RENAME TO "PrismaReleaseCheckKey_old";
CREATE TYPE "PrismaReleaseCheckKey" AS ENUM ('ROUNDS_SCHEDULED', 'FIELD_LOADED', 'TIERS_ASSIGNED', 'TIERS_FILLED', 'PRICES_ASSIGNED', 'BRACKET_COMPLETE', 'SEATS_FILLED', 'CONTEST_SETUPS_ON', 'FORMAT_SCORED');
ALTER TABLE "sport_events" ALTER COLUMN "auto_release_failed_checks" DROP DEFAULT;
ALTER TABLE "sport_events" ALTER COLUMN "auto_release_failed_checks" TYPE "PrismaReleaseCheckKey"[] USING ("auto_release_failed_checks"::text[]::"PrismaReleaseCheckKey"[]);
ALTER TABLE "sport_events" ALTER COLUMN "auto_release_failed_checks" SET DEFAULT ARRAY[]::"PrismaReleaseCheckKey"[];
DROP TYPE "PrismaReleaseCheckKey_old";
