-- #3113 (epic #3089): the version of an event's results a board reads, one more on each write that
-- changes a result, in that write's unit of work. Nothing reads it until the leaderboard cache.
ALTER TABLE "sport_events" ADD COLUMN "results_version" INTEGER NOT NULL DEFAULT 0;
