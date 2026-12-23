-- #3284 (epic #3280, slice 2a, Game status): a Game's status, as far as a root admin may enter one
-- (today only that it will not be played), is a fact a root admin may correct over the feed. It is
-- keyed by the Game, as its kickoff is, so the table gains no column: the fact joins the pairing
-- check of that key. The partial unique index of standing rows is per (fact, key) already.

ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'GAME_STATUS';

-- A new enum value cannot be used in the transaction that adds it, so the check compares the
-- fact's text.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_kickoff_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_kickoff_subject"
  CHECK (("fact"::text IN ('GAME_KICKOFF', 'GAME_STATUS')) = ("sport_event_round_match_game_id" IS NOT NULL));
