-- #3284 (epic #3280, slice 4, box score): one stat of a player's box score in one Game is a fact a
-- root admin may correct over the feed, or fill where the feed never sent it. It is keyed by the
-- player's stat row in the Game, one row per Game, player and stat, the grain the feed states it.
-- A fill's row is created by the box score writer before the override keys it.
-- A row an override has ever keyed stays: a removed fill empties its value, so a stat is not
-- stated either with no row or with a row whose value is null.

-- AlterTable
ALTER TABLE "sport_event_round_match_game_player_stats" ALTER COLUMN "value" DROP NOT NULL;

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'GAME_PLAYER_STAT';

-- AlterTable
ALTER TABLE "admin_overrides" ADD COLUMN "sport_event_round_match_game_player_stat_id" UUID;

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `adminOverrideSubjectKeyOf` in code, which a data integration test holds against these checks.
-- The fact is compared as text: a value added to an enum cannot be used as one in the transaction
-- that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_one_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id", "sport_event_round_match_game_player_stat_id", "sport_event_participant_id", "sport_league_season_id", "participant_id", "sport_event_slot_participant_valuation_id", "sport_event_id", "season_slot_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_player_stat_subject"
  CHECK (("fact"::text = 'GAME_PLAYER_STAT') = ("sport_event_round_match_game_player_stat_id" IS NOT NULL));

-- One standing override per fact and stat row; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_player_stat_key" ON "admin_overrides"("fact", "sport_event_round_match_game_player_stat_id")
  WHERE "status" <> 'CLOSED' AND "sport_event_round_match_game_player_stat_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_player_stat_fact_idx" ON "admin_overrides"("sport_event_round_match_game_player_stat_id", "fact");

-- AddForeignKey: RESTRICT, as every override subject key: the box score writer keeps a held row in
-- place, and a deliberate delete (a Game's) removes the row's overrides first as a named step.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_player_stat_fkey" FOREIGN KEY ("sport_event_round_match_game_player_stat_id") REFERENCES "sport_event_round_match_game_player_stats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
