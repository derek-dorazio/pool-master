-- #3282 (epic #3280): the POOLMASTER provider, real data we curate from published sources for a
-- league no licensed feed supplies. Its reads return loaded documents, so it has no connection,
-- nothing is queued for it on a clock, and it takes no webhooks. Its provider leagues are made
-- through the API by a root admin, never here.
INSERT INTO "providers" ("id", "code", "name", "sync_start", "webhooks_enabled", "has_player_stats", "is_enabled", "updated_at")
VALUES ('8c2d4b60-5e1f-4a37-b9c8-2f6a1d3e7b90', 'POOLMASTER', 'PoolMaster', 'ON_LOAD', false, false, true, CURRENT_TIMESTAMP);
