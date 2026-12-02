-- Drop columns nothing writes (#2343 findings, decided 2026-12-02):
-- #2363 users.auth_id: sign-up is email only, so it was always null.
-- #2362 participants.photo_url and photo_last_updated: no feed sends a participant photo and no
--       screen shows one.
-- #2361 contest_entry_picks.tier and cost: a pick's tier and price are its field row's.
-- #2348 sport_event_round_match_games.venue and location: no Game writer or feed sets them; an
--       event's own venue and location stay.
ALTER TABLE "users" DROP COLUMN "auth_id";
ALTER TABLE "participants" DROP COLUMN "photo_url", DROP COLUMN "photo_last_updated";
ALTER TABLE "contest_entry_picks" DROP COLUMN "tier", DROP COLUMN "cost";
ALTER TABLE "sport_event_round_match_games" DROP COLUMN "venue", DROP COLUMN "location";
