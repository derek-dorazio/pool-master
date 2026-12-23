-- #3113 (epic #3089): when an event's results last changed, stamped by every results writer in
-- its unit of work. Null until the first such write; nothing reads it until the leaderboard cache.
ALTER TABLE "sport_events" ADD COLUMN "results_changed_at" TIMESTAMPTZ;
