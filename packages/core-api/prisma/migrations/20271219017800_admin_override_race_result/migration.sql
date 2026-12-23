-- #3284 (epic #3280, slice 3, race result): a runner's result in a race (how it ended and its
-- finishing place) is a fact a root admin may correct over the feed. It is keyed by the runner's
-- Game side result, as a golfer's round is, so the table gains no column: the fact joins the
-- pairing check of that key. The partial unique index of standing rows is per (fact, key) already.

ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'RACE_RESULT';

-- A new enum value cannot be used in the transaction that adds it, so the check compares the
-- fact's text.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_side_result_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_side_result_subject"
  CHECK (("fact"::text IN ('GAME_PERIOD_SCORES', 'GAME_SIDE_SCORE', 'STROKE_PLAY_ROUND', 'RACE_RESULT')) = ("sport_event_round_match_game_side_result_id" IS NOT NULL));
