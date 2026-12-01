-- Slice 23 (#2027, plan §5): composites as platform scoring profiles of weights per stat, each
-- sport league's pick, the composite a contest records, and a player's composite score per Game.

-- AlterTable
ALTER TABLE "contests" ADD COLUMN     "platform_scoring_profile_id" UUID;

-- AlterTable
ALTER TABLE "sport_leagues" ADD COLUMN     "platform_scoring_profile_id" UUID;

-- CreateTable
CREATE TABLE "platform_scoring_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "platform_scoring_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_scoring_profile_weights" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_scoring_profile_id" UUID NOT NULL,
    "stat" "PrismaSportStat" NOT NULL,
    "points" INTEGER NOT NULL,
    "per_units" INTEGER NOT NULL DEFAULT 1,
    "order_index" INTEGER NOT NULL,

    CONSTRAINT "platform_scoring_profile_weights_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_event_round_match_game_player_scores" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_event_round_match_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "platform_scoring_profile_id" UUID NOT NULL,
    "value" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_event_round_match_game_player_scores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_scoring_profiles_code_key" ON "platform_scoring_profiles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "platform_scoring_profile_weights_stat_key" ON "platform_scoring_profile_weights"("platform_scoring_profile_id", "stat");

-- CreateIndex
CREATE UNIQUE INDEX "platform_scoring_profile_weights_order_key" ON "platform_scoring_profile_weights"("platform_scoring_profile_id", "order_index");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_scores_player_idx" ON "sport_event_round_match_game_player_scores"("sport_league_id", "participant_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_scores_game_idx" ON "sport_event_round_match_game_player_scores"("sport_event_round_match_id", "sport_event_round_match_game_id");

-- CreateIndex
CREATE INDEX "sport_event_round_match_game_player_scores_profile_idx" ON "sport_event_round_match_game_player_scores"("platform_scoring_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_match_game_player_scores_key" ON "sport_event_round_match_game_player_scores"("sport_event_round_match_game_id", "participant_id", "platform_scoring_profile_id");

-- CreateIndex
CREATE INDEX "contests_platform_scoring_profile_id_idx" ON "contests"("platform_scoring_profile_id");

-- CreateIndex
CREATE INDEX "sport_leagues_platform_scoring_profile_id_idx" ON "sport_leagues"("platform_scoring_profile_id");

-- AddForeignKey
ALTER TABLE "sport_leagues" ADD CONSTRAINT "sport_leagues_platform_scoring_profile_id_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_scoring_profile_weights" ADD CONSTRAINT "platform_scoring_profile_weights_platform_scoring_profile__fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contests" ADD CONSTRAINT "contests_platform_scoring_profile_id_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_game_fkey" FOREIGN KEY ("sport_event_round_match_id", "sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("sport_event_round_match_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_player_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_player_scores" ADD CONSTRAINT "sport_event_round_match_game_player_scores_platform_scorin_fkey" FOREIGN KEY ("platform_scoring_profile_id") REFERENCES "platform_scoring_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A weight earns `points` for every `per_units` of its stat; the order lists stats from 1.
ALTER TABLE "platform_scoring_profile_weights" ADD CONSTRAINT "platform_scoring_profile_weights_per_units_check" CHECK ("per_units" >= 1);
ALTER TABLE "platform_scoring_profile_weights" ADD CONSTRAINT "platform_scoring_profile_weights_order_index_check" CHECK ("order_index" >= 1);

-- The five composites, as they were scored before #1998 removed them from code (20f9da3^).
INSERT INTO "platform_scoring_profiles" ("code", "description", "updated_at") VALUES
  ('REDZONE', 'American football: 6 points per passing, rushing or receiving touchdown, 1 per reception, and 1 per 10 passing, rushing and receiving yards, the game total rounded down.', CURRENT_TIMESTAMP),
  ('TRIPLE_THREAT', 'Basketball: points plus rebounds plus assists.', CURRENT_TIMESTAMP),
  ('POWER_PLAY', 'Hockey: 2 points per goal, 1 per assist and 1 per shot on goal.', CURRENT_TIMESTAMP),
  ('BOX_SCORE', 'Baseball: total bases plus runs, runs batted in, walks and stolen bases.', CURRENT_TIMESTAMP),
  ('HAT_TRICK', 'Soccer: 3 points per goal, 2 per assist and 1 per shot on target.', CURRENT_TIMESTAMP);

INSERT INTO "platform_scoring_profile_weights" ("platform_scoring_profile_id", "stat", "points", "per_units", "order_index")
SELECT p."id", w."stat"::"PrismaSportStat", w."points", w."per_units", w."order_index"
FROM "platform_scoring_profiles" p
JOIN (VALUES
  ('REDZONE', 'PASSING_TOUCHDOWNS', 6, 1, 1),
  ('REDZONE', 'RUSHING_TOUCHDOWNS', 6, 1, 2),
  ('REDZONE', 'RECEIVING_TOUCHDOWNS', 6, 1, 3),
  ('REDZONE', 'RECEPTIONS', 1, 1, 4),
  ('REDZONE', 'PASSING_YARDS', 1, 10, 5),
  ('REDZONE', 'RUSHING_YARDS', 1, 10, 6),
  ('REDZONE', 'RECEIVING_YARDS', 1, 10, 7),
  ('TRIPLE_THREAT', 'POINTS', 1, 1, 1),
  ('TRIPLE_THREAT', 'REBOUNDS', 1, 1, 2),
  ('TRIPLE_THREAT', 'ASSISTS', 1, 1, 3),
  ('POWER_PLAY', 'GOALS', 2, 1, 1),
  ('POWER_PLAY', 'ASSISTS', 1, 1, 2),
  ('POWER_PLAY', 'SHOTS_ON_GOAL', 1, 1, 3),
  ('BOX_SCORE', 'TOTAL_BASES', 1, 1, 1),
  ('BOX_SCORE', 'RUNS', 1, 1, 2),
  ('BOX_SCORE', 'RUNS_BATTED_IN', 1, 1, 3),
  ('BOX_SCORE', 'WALKS', 1, 1, 4),
  ('BOX_SCORE', 'STOLEN_BASES', 1, 1, 5),
  ('HAT_TRICK', 'GOALS', 3, 1, 1),
  ('HAT_TRICK', 'ASSISTS', 2, 1, 2),
  ('HAT_TRICK', 'SHOTS_ON_TARGET', 1, 1, 3)
) AS w("code", "stat", "points", "per_units", "order_index") ON w."code" = p."code";

-- A league that takes players (it has playing positions, which its roster sync reads players by)
-- scores the composite of its stats; every other league scores none until a root admin picks one.
UPDATE "sport_leagues" l
SET "platform_scoring_profile_id" = p."id"
FROM "sports" s, "platform_scoring_profiles" p
WHERE s."id" = l."sport_id"
  AND EXISTS (SELECT 1 FROM "sport_league_positions" pos WHERE pos."sport_league_id" = l."id")
  AND p."code" = CASE s."sport"::text
    WHEN 'FOOTBALL' THEN 'REDZONE'
    WHEN 'BASKETBALL' THEN 'TRIPLE_THREAT'
    WHEN 'HOCKEY' THEN 'POWER_PLAY'
    WHEN 'BASEBALL' THEN 'BOX_SCORE'
    WHEN 'SOCCER' THEN 'HAT_TRICK'
  END;

-- The job that scores a Game's players when its box score changes.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE IF NOT EXISTS 'SCORE_GAME_PLAYERS';
