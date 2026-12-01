-- Slice 17 part D (#2016): a game pick is a pick of a round match, and a pick on a game the feed
-- postpones, or moves to another slot, is voided: it stays, with when and why, and counts for
-- nothing. The table, its keys and its indexes take the new name; every row stays as it is, none
-- voided.

ALTER TABLE "contest_entry_match_predictions" RENAME TO "contest_entry_round_match_predictions";
ALTER TABLE "contest_entry_round_match_predictions" RENAME CONSTRAINT "contest_entry_match_predictions_pkey" TO "contest_entry_round_match_predictions_pkey";
ALTER TABLE "contest_entry_round_match_predictions" RENAME CONSTRAINT "contest_entry_match_predictions_confidence_positive" TO "contest_entry_round_match_predictions_confidence_positive";
ALTER TABLE "contest_entry_round_match_predictions" RENAME CONSTRAINT "contest_entry_match_predictions_contest_entry_id_fkey" TO "contest_entry_round_match_predictions_contest_entry_id_fkey";
ALTER TABLE "contest_entry_round_match_predictions" RENAME CONSTRAINT "contest_entry_match_predictions_side_fkey" TO "contest_entry_round_match_predictions_side_fkey";
ALTER TABLE "contest_entry_round_match_predictions" RENAME CONSTRAINT "contest_entry_match_predictions_sport_event_participant_id_fkey" TO "contest_entry_round_match_predictions_sport_event_particip_fkey";
ALTER TABLE "contest_entry_round_match_predictions" RENAME CONSTRAINT "contest_entry_match_predictions_sport_event_round_match_id_fkey" TO "contest_entry_round_match_predictions_sport_event_round_ma_fkey";
ALTER INDEX "contest_entry_match_predictions_sport_event_participant_id_idx" RENAME TO "contest_entry_round_match_predictions_sport_event_participa_idx";
ALTER INDEX "contest_entry_match_predictions_contest_entry_id_sport_even_key" RENAME TO "contest_entry_round_match_predictions_contest_entry_id_spor_key";
ALTER INDEX "contest_entry_match_predictions_sport_event_round_match_id__idx" RENAME TO "contest_entry_round_match_predictions_sport_event_round_mat_idx";

CREATE TYPE "PrismaPredictionVoidReason" AS ENUM ('GAME_MOVED', 'GAME_POSTPONED');

ALTER TABLE "contest_entry_round_match_predictions"
    ADD COLUMN "voided_at" TIMESTAMPTZ,
    ADD COLUMN "void_reason" "PrismaPredictionVoidReason";

-- A voided pick says when and why; a pick that stands says neither.
ALTER TABLE "contest_entry_round_match_predictions" ADD CONSTRAINT "contest_entry_round_match_predictions_void_together"
    CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL));

-- The job voiding an event's picks on games the feed postponed or moved to another slot.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'VOID_UNPLAYED_GAME_PICKS';
