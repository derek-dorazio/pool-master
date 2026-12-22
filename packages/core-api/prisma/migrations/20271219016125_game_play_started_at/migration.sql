-- #3558: when a Game's play was recorded as started, written by its status owner on the move to
-- IN_PROGRESS. A SCHEDULED Game has not started, so it holds none.
ALTER TABLE "sport_event_round_match_games" ADD COLUMN "play_started_at" TIMESTAMPTZ;

ALTER TABLE "sport_event_round_match_games" ADD CONSTRAINT "sport_event_round_match_games_play_started_at_check"
  CHECK ("status" <> 'SCHEDULED' OR "play_started_at" IS NULL);
