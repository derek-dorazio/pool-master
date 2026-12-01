-- Slice 24.2 (#2029): the box score backfill of player rating windows. One job type joins the
-- enum, and the NFL positions take their confirmed baselines. No table changes.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'BACKFILL_RATING_BOX_SCORES';

-- The NFL's field-eligible positions' baselines (#2028, confirmed by Derek 2026-12-01): about what
-- a startable player at the position scores in a Game under the league's composite, which a short
-- history is filled with. Data, keyed by the league and the position code; a league whose
-- positions are seeded later sets its own.
UPDATE "sport_league_positions" pos
SET "baseline_rating" = b.baseline_rating, "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES ('QB', 22), ('RB', 12), ('WR', 11), ('TE', 8)) AS b(code, baseline_rating)
WHERE pos."sport_league_id" = 'f91f2566-1978-4171-a706-ae417c4d601a'
  AND pos."code" = b.code;
