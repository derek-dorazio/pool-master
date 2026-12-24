-- #3114 (epic #3089): the version of what can move an event's pick reveal (kickoffs, starts, locks),
-- one more on each write that can move one, so a leaderboard kept before it is never served after.
ALTER TABLE "sport_events" ADD COLUMN "schedule_version" INTEGER NOT NULL DEFAULT 0;
