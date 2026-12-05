-- #2165: a ranked pick'em. A week's poll is stored once per week Season slot, a provider league
-- says how many teams its weekly poll ranks, and a pick'em's rules may narrow the week to the games
-- with a team ranked at or better than its top N.

-- AlterTable
ALTER TABLE "contest_rules_pick_ems" ADD COLUMN     "ranked_top_n" INTEGER;
ALTER TABLE "contest_rules_pick_ems" ADD CONSTRAINT contest_rules_pick_ems_ranked_top_n_check CHECK (ranked_top_n IS NULL OR ranked_top_n >= 1);

-- AlterTable
ALTER TABLE "provider_leagues" ADD COLUMN     "poll_rank_count" INTEGER;
ALTER TABLE "provider_leagues" ADD CONSTRAINT provider_leagues_poll_rank_count_check CHECK (poll_rank_count IS NULL OR poll_rank_count >= 1);

-- BALLDONTLIE's college football poll ranks a Top 25.
UPDATE "provider_leagues" SET "poll_rank_count" = 25 WHERE "id" = 'bfc42999-f420-4289-8c3a-4e69699b0304';

-- CreateTable
CREATE TABLE "sport_league_season_competition_slot_poll_ranks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_slot_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "rank" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_season_competition_slot_poll_ranks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sport_league_season_competition_slot_poll_ranks_rank_check CHECK (rank >= 1)
);

-- CreateIndex
CREATE INDEX "sport_league_season_competition_slot_poll_ranks_participant_idx" ON "sport_league_season_competition_slot_poll_ranks"("participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slot_poll_ranks_team_key" ON "sport_league_season_competition_slot_poll_ranks"("season_slot_id", "participant_id");

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_poll_ranks" ADD CONSTRAINT "sport_league_season_competition_slot_poll_ranks_season_slo_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_poll_ranks" ADD CONSTRAINT "sport_league_season_competition_slot_poll_ranks_participan_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
