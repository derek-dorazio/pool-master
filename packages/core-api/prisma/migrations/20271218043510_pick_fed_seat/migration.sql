-- 10h.2f.2b: a bracket pick of a play-in-fed side names the seat, never a play-in team (#2350).
-- A pick names a team or a fed seat, exactly one. No existing pick is on a fed side: no event
-- has loaded a play-in link yet, so every row keeps its team.

-- AlterTable
ALTER TABLE "contest_entry_round_match_predictions" ADD COLUMN     "fed_season_seat_id" UUID,
ALTER COLUMN "sport_event_participant_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "contest_entry_round_match_predictions_fed_season_seat_id_idx" ON "contest_entry_round_match_predictions"("fed_season_seat_id");

-- AddForeignKey
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_fed_season_seat_id_fkey" FOREIGN KEY ("fed_season_seat_id") REFERENCES "sport_league_season_competition_slot_bracket_seats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A pick names a team or a fed seat, never both, never neither.
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_holder_check"
  CHECK (num_nonnulls("sport_event_participant_id", "fed_season_seat_id") = 1);

-- A seat pick whose seat a play-in no longer feeds is voided (a link correction).
ALTER TYPE "PrismaPredictionVoidReason" ADD VALUE 'PLAY_IN_LINK_CHANGED';
