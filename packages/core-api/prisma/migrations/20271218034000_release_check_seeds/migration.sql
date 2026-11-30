-- Slice 14b (#2049): an event is released by its next slot to start, so "not started" is no
-- longer a ready check, and a release now checks a reseeded slot's seeds.
-- Postgres cannot drop an enum value, so the type is rebuilt: NOT_STARTED leaves every stored
-- hold, the column moves to the new type, and the old type goes.
ALTER TYPE "PrismaReleaseCheckKey" RENAME TO "PrismaReleaseCheckKey_old";

CREATE TYPE "PrismaReleaseCheckKey" AS ENUM ('ROUNDS_SCHEDULED', 'FIELD_LOADED', 'TIERS_ASSIGNED', 'TIERS_FILLED', 'PRICES_ASSIGNED', 'BRACKET_COMPLETE', 'SEEDS_PRESENT', 'CONTEST_SETUPS_ON');

ALTER TABLE "sport_events" ALTER COLUMN "auto_release_failed_checks" DROP DEFAULT;

ALTER TABLE "sport_events"
  ALTER COLUMN "auto_release_failed_checks" TYPE "PrismaReleaseCheckKey"[]
  USING array_remove("auto_release_failed_checks", 'NOT_STARTED'::"PrismaReleaseCheckKey_old")::text[]::"PrismaReleaseCheckKey"[];

ALTER TABLE "sport_events" ALTER COLUMN "auto_release_failed_checks" SET DEFAULT ARRAY[]::"PrismaReleaseCheckKey"[];

DROP TYPE "PrismaReleaseCheckKey_old";
