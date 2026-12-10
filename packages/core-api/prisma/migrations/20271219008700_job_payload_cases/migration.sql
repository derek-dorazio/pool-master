-- #3014: a background job payload holds only the ids of its subject, the moment of the change and
-- who asked; a job that answers more than one question names its case in `of`. Every row of the
-- five reshaped types is rewritten into its new shape (queued ones run in it; finished ones are
-- read again by a given-up Sync now's run lookup and on Activity), so no reader keeps the old one.
-- Each statement skips a row already in the new shape, so running it again changes nothing.

-- SETTLE_SLOT_CONTESTS: the runner reads whether the slot completed from the slot itself.
UPDATE "background_jobs"
SET "payload" = "payload" - 'completed'
WHERE "type" = 'SETTLE_SLOT_CONTESTS' AND "payload" ? 'completed';

-- SYNC_LEAGUE_EVENTS: one named Season, or the current Season and every later one.
UPDATE "background_jobs"
SET "payload" = "payload" || jsonb_build_object('of', CASE WHEN "payload" ? 'sportLeagueSeasonId' THEN 'SEASON' ELSE 'ALL_SEASONS' END)
WHERE "type" = 'SYNC_LEAGUE_EVENTS' AND NOT "payload" ? 'of';

-- SYNC_EVENT_FIELD, SYNC_EVENT_SCORES: the run a Sync now submitted, or a run of its own.
UPDATE "background_jobs"
SET "payload" = "payload" || jsonb_build_object('of', CASE WHEN "payload" ? 'syncRunId' THEN 'SUBMITTED_RUN' ELSE 'OWN_RUN' END)
WHERE "type" IN ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES') AND NOT "payload" ? 'of';

-- BUILD_PLAYER_TIER_SETS: the league's first slots (no rated slot), or a rating run's ratings as of
-- a slot. A rating build queued before #2688 carries no rating time: the time it was queued stands in.
UPDATE "background_jobs"
SET "payload" = CASE
  WHEN "payload"->>'ratedAsOfSeasonSlotId' IS NULL
    THEN jsonb_build_object('of', 'FIRST_SLOTS', 'sportLeagueId', "payload"->'sportLeagueId')
  ELSE jsonb_build_object(
    'of', 'RATINGS',
    'sportLeagueId', "payload"->'sportLeagueId',
    'ratedAsOfSeasonSlotId', "payload"->'ratedAsOfSeasonSlotId',
    'ratedAt', COALESCE("payload"->>'ratedAt', to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  )
END
WHERE "type" = 'BUILD_PLAYER_TIER_SETS' AND NOT "payload" ? 'of';

-- SCORE_GAME_PLAYERS: the final box score Games are always named, none being an empty list.
UPDATE "background_jobs"
SET "payload" = "payload" || jsonb_build_object('finalBoxScoreGameIds', '[]'::jsonb)
WHERE "type" = 'SCORE_GAME_PLAYERS' AND NOT "payload" ? 'finalBoxScoreGameIds';
