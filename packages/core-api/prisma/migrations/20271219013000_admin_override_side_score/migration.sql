-- #3284 (epic #3280, slice 2a): a side's final score in a Game is a fact a root admin may
-- correct over the feed, as its period scores are (#3281). Its override is keyed by the same
-- Game side result, so the table gains no column: the fact joins the pairing check of that key.
-- The partial unique index of standing rows is per (fact, key) already, so a side may hold one
-- standing override of its periods and one of its final at once.

ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'GAME_SIDE_SCORE';

-- A new enum value cannot be used in the transaction that adds it, so the check compares the
-- fact's text.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_period_scores_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_side_result_subject"
  CHECK (("fact"::text IN ('GAME_PERIOD_SCORES', 'GAME_SIDE_SCORE')) = ("sport_event_round_match_game_side_result_id" IS NOT NULL));
