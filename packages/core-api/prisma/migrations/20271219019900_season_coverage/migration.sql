-- #2971 slice D: whole-Season coverage, for the random draw first.
--
-- 1. SEASON, a fourth coverage mode: every listed slot of a Season, across its competitions, in
--    play order. The templates that use it come in the next migration, since a new enum value
--    cannot be used in the transaction that adds it.
ALTER TYPE "PrismaTemplateCoverageMode" ADD VALUE 'SEASON';

-- 2. A Season-team roster pick, in its own table: a contest covering a whole Season deals Season
--    teams, and a dealt team is no single event's field row (domain-model-conventions §9, no
--    nullable either/or parents, so not a second column on contest_entry_picks).
CREATE TABLE "contest_entry_season_team_picks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_id" UUID NOT NULL,
    "sport_league_season_team_id" UUID NOT NULL,
    "is_auto_picked" BOOLEAN NOT NULL,
    "lineup_slot" INTEGER,
    "pick_sequence" INTEGER,
    "picked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_season_team_picks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "contest_entry_season_team_picks_entry_id_sport_league_seaso_key" ON "contest_entry_season_team_picks"("entry_id", "sport_league_season_team_id");
CREATE INDEX "contest_entry_season_team_picks_sport_league_season_team_id_idx" ON "contest_entry_season_team_picks"("sport_league_season_team_id");
ALTER TABLE "contest_entry_season_team_picks" ADD CONSTRAINT "contest_entry_season_team_picks_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "contest_entry_season_team_picks" ADD CONSTRAINT "contest_entry_season_team_picks_sport_league_season_team_i_fkey" FOREIGN KEY ("sport_league_season_team_id") REFERENCES "sport_league_season_teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3. What a win scores in a covered slot that plays no knockout round (a regular-season week, a
--    group matchday). Null keeps today's scoring: such a slot scores nothing. Knockout round points
--    only; a correct pick has none.
ALTER TABLE "contest_scoring_game_points" ADD COLUMN "non_knockout_points_per_win" INTEGER;
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT contest_scoring_game_points_non_knockout_check CHECK ((("non_knockout_points_per_win" IS NULL) OR (("non_knockout_points_per_win" >= 1) AND (scoring_definition = 'KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition"))));
