-- #3284 (epic #3280, slice 2a, golf round): a competitor's round of stroke play (strokes, to par,
-- holes thru and how the round ended) is a fact a root admin may correct over the feed. It is
-- keyed by the round's Game side result, as a side's period scores and final are, so the table
-- gains no column: the fact joins the pairing check of that key. The partial unique index of
-- standing rows is per (fact, key) already.

ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'STROKE_PLAY_ROUND';

-- A new enum value cannot be used in the transaction that adds it, so the check compares the
-- fact's text.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_side_result_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_side_result_subject"
  CHECK (("fact"::text IN ('GAME_PERIOD_SCORES', 'GAME_SIDE_SCORE', 'STROKE_PLAY_ROUND')) = ("sport_event_round_match_game_side_result_id" IS NOT NULL));
