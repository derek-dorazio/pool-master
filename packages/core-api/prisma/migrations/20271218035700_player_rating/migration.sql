-- Slice 24.1 (#2028): player rating. A league's rating profile holds every number the rating uses;
-- each playing position gets a baseline rating; each roster row stores its rating and the Season
-- slot it is as of. The rating job, the missing-history finding and RATING as a field order
-- basis join the enums. Every league with field-eligible positions gets STANDARD, the same fact
-- the composite was set on (#2321). No row moves; dropping what this adds reverses it.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RATE_LEAGUE_PLAYERS';

-- AlterEnum
ALTER TYPE "PrismaFieldOrderBasis" ADD VALUE 'RATING';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'PLAYER_RATING_HISTORY_MISSING';

-- AlterEnum
ALTER TYPE "ValuationSource" ADD VALUE 'AUTO_RATING';

-- AlterTable
ALTER TABLE "sport_league_positions" ADD COLUMN     "baseline_rating" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sport_league_season_participant_teams" ADD COLUMN     "rated_at" TIMESTAMPTZ,
ADD COLUMN     "rating" DOUBLE PRECISION,
ADD COLUMN     "rating_as_of_season_slot_id" UUID;

-- AlterTable
ALTER TABLE "sport_leagues" ADD COLUMN     "platform_rating_profile_id" UUID;

-- CreateTable
CREATE TABLE "platform_rating_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "games_counted" INTEGER NOT NULL,
    "lowest_dropped" INTEGER NOT NULL,
    "baseline_fill_percent" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_rating_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_rating_profiles_code_key" ON "platform_rating_profiles"("code");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_rating_profile_id_idx" ON "sport_leagues"("platform_rating_profile_id");

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_rating_profile_id_fkey" FOREIGN KEY ("platform_rating_profile_id") REFERENCES "platform_rating_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_participant_teams" ADD CONSTRAINT "sport_league_season_participant_teams_rating_as_of_fkey" FOREIGN KEY ("sport_league_id", "rating_as_of_season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The window holds at least one Game, keeps at least one value, and fills with 0 to 100 percent
-- of the baseline.
ALTER TABLE "platform_rating_profiles" ADD CONSTRAINT "platform_rating_profiles_games_counted_check" CHECK ("games_counted" BETWEEN 1 AND 20);
ALTER TABLE "platform_rating_profiles" ADD CONSTRAINT "platform_rating_profiles_lowest_dropped_check" CHECK ("lowest_dropped" >= 0 AND "lowest_dropped" < "games_counted");
ALTER TABLE "platform_rating_profiles" ADD CONSTRAINT "platform_rating_profiles_baseline_fill_percent_check" CHECK ("baseline_fill_percent" BETWEEN 0 AND 100);

INSERT INTO "platform_rating_profiles" ("code", "description", "games_counted", "lowest_dropped", "baseline_fill_percent", "updated_at") VALUES
  ('STANDARD', 'The team''s last 4 completed Games, the lowest dropped, a short history filled at the full position baseline.', 4, 1, 100, CURRENT_TIMESTAMP);

UPDATE "sport_leagues" l
SET "platform_rating_profile_id" = p."id"
FROM "platform_rating_profiles" p
WHERE p."code" = 'STANDARD'
  AND EXISTS (SELECT 1 FROM "sport_league_positions" pos WHERE pos."sport_league_id" = l."id" AND pos."is_field_eligible");

-- The NFL's field-eligible positions' baselines (#2028): a Redzone score a startable player at
-- the position averages, which a short history is filled with. Data, keyed by the league and the
-- position code; a league whose positions are seeded later sets its own.
UPDATE "sport_league_positions" pos
SET "baseline_rating" = b.baseline_rating, "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES ('QB', 22), ('RB', 12), ('WR', 11), ('TE', 8)) AS b(code, baseline_rating)
WHERE pos."sport_league_id" = 'f91f2566-1978-4171-a706-ae417c4d601a'
  AND pos."code" = b.code;
