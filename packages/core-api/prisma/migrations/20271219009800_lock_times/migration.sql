-- #3077 (epic #3074): the moment entries and picks close is Poolmaster's own lock time, kept apart
-- from the feed's start. Each sport league names a lock profile; each Season slot and Game holds its
-- lock and where it came from. The REFRESH_EVENT_LOCKS job works the locks out; the next migration
-- queues one per event (Postgres uses a new enum value only once this one has committed).

-- CreateEnum
CREATE TYPE "PrismaLockSource" AS ENUM ('WINDOW', 'START_DATE', 'START_TIME', 'ADMIN');

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'REFRESH_EVENT_LOCKS';

-- CreateTable
CREATE TABLE "platform_lock_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "lead_minutes" INTEGER NOT NULL,
    "fallback_days_before" INTEGER NOT NULL,
    "fallback_minute_of_day" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_lock_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_lock_profiles_lead_minutes_check" CHECK ("lead_minutes" >= 0),
    CONSTRAINT "platform_lock_profiles_fallback_days_before_check" CHECK ("fallback_days_before" >= 0),
    CONSTRAINT "platform_lock_profiles_fallback_minute_of_day_check" CHECK ("fallback_minute_of_day" >= 0 AND "fallback_minute_of_day" < 1440)
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_lock_profiles_code_key" ON "platform_lock_profiles"("code");

-- The two profiles (Derek 12-10): five minutes before a timed start everywhere. A start with no
-- time locks at noon that day in the sport league's zone, except where play starts early in the
-- morning (golf, cycling, running), which locks at the midnight going into the first day: a
-- Thursday-to-Sunday golf event locks Wednesday at midnight.
INSERT INTO "platform_lock_profiles" ("code", "description", "lead_minutes", "fallback_days_before", "fallback_minute_of_day", "updated_at") VALUES
  ('STANDARD', 'Five minutes before a timed start; a start fed as a day only, or a slot dated only by its window, locks at noon that day in the sport league''s time zone.', 5, 0, 720, now()),
  ('EARLY_START', 'Five minutes before a timed start; a start fed as a day only, or a slot dated only by its window, locks at the midnight going into that day in the sport league''s time zone, since play begins early in the morning (a Thursday golf event locks Wednesday at midnight).', 5, 0, 0, now());

-- AlterTable: every league names a profile.
ALTER TABLE "sport_leagues" ADD COLUMN "platform_lock_profile_id" UUID;
UPDATE "sport_leagues" l
SET "platform_lock_profile_id" = p."id"
FROM "sports" s, "platform_lock_profiles" p
WHERE s."id" = l."sport_id"
  AND p."code" = CASE WHEN s."sport" IN ('GOLF', 'CYCLING', 'RUNNING') THEN 'EARLY_START' ELSE 'STANDARD' END;
ALTER TABLE "sport_leagues" ALTER COLUMN "platform_lock_profile_id" SET NOT NULL;
CREATE INDEX "sport_leagues_platform_lock_profile_id_idx" ON "sport_leagues"("platform_lock_profile_id");
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_lock_profile_id_fkey" FOREIGN KEY ("platform_lock_profile_id") REFERENCES "platform_lock_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: the lock on each slot and Game, and where it came from, set together.
ALTER TABLE "sport_league_season_competition_slots" ADD COLUMN "locks_at" TIMESTAMPTZ, ADD COLUMN "lock_source" "PrismaLockSource";
ALTER TABLE "sport_league_season_competition_slots" ADD CONSTRAINT "sport_league_season_competition_slots_lock_check" CHECK (("locks_at" IS NULL) = ("lock_source" IS NULL));
ALTER TABLE "sport_event_round_match_games" ADD COLUMN "locks_at" TIMESTAMPTZ, ADD COLUMN "lock_source" "PrismaLockSource";
ALTER TABLE "sport_event_round_match_games" ADD CONSTRAINT "sport_event_round_match_games_lock_check" CHECK (("locks_at" IS NULL) = ("lock_source" IS NULL));
