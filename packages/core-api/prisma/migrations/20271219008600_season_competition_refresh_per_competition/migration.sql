-- #3013: the REFRESH_SEASON_COMPETITION_STATUS job no longer has a whole-Season case. The baseline
-- reference data queues one such job per Season to first fill the seeded competitions, so on a
-- database where they have not run yet, each is replaced by one per-competition job (the request
-- `competitionRefresh` writes) and the Season job is deleted. Where they already ran, nothing is
-- queued and this changes nothing.

INSERT INTO "background_jobs" ("type", "payload", "status", "dedupe_key", "sport_league_id", "trigger")
SELECT
  'REFRESH_SEASON_COMPETITION_STATUS',
  jsonb_build_object('of', 'COMPETITION', 'sportLeagueId', c."sport_league_id", 'seasonCompetitionId', c."id"),
  'QUEUED',
  'REFRESH_SEASON_COMPETITION_STATUS:COMPETITION:' || c."id",
  c."sport_league_id",
  'SYSTEM'
FROM "background_jobs" j
JOIN "sport_league_season_competitions" c ON c."sport_league_season_id" = (j."payload"->>'sportLeagueSeasonId')::uuid
WHERE j."type" = 'REFRESH_SEASON_COMPETITION_STATUS'
  AND j."status" = 'QUEUED'
  AND j."payload"->>'of' = 'SEASON'
ON CONFLICT ("dedupe_key") DO NOTHING;

DELETE FROM "background_jobs"
WHERE "type" = 'REFRESH_SEASON_COMPETITION_STATUS'
  AND "payload"->>'of' = 'SEASON';
