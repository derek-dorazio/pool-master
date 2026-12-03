-- League model 14c (#2158): a Season competition's status and champion bubble up from its Season
-- slots, and a Season phase's status from its competitions; the championship year closes when a
-- Season's last phase completes, not when its last slot does.

-- The two findings a competition's champion raises.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'CHAMPION_UNDETERMINED';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'CHAMPION_CHANGED';

-- A year close still waiting, or FAILED and open to a retry, was queued with the old payload (an
-- event and its slot), which no longer parses; a Season's phase completing queues the new one. The
-- refresh this migration queues completes every phase whose competitions are done, so a year that
-- should close does.
DELETE FROM "background_jobs" WHERE "type" = 'CLOSE_SEASON_CHAMPIONSHIP_YEARS' AND "status" IN ('QUEUED', 'FAILED');

-- The two refresh jobs. The enum is swapped rather than extended, because the jobs below are
-- inserted in this same transaction and Postgres cannot use a value added in it. The existing
-- values keep the order the database has them in, and the two new ones go last, as an added value
-- would.
CREATE TYPE "PrismaBackgroundJobType_new" AS ENUM ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'SETTLE_GAME_CONTESTS', 'REBUILD_LEADERBOARDS', 'CONTEST_REOPENED_EMAILS', 'SYNC_LEAGUE_EVENTS', 'RELEASE_SPORT_EVENT', 'SYNC_EVENT_GAMES_AND_TIERS', 'ACTIVATE_EVENT_CONTESTS', 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS', 'SYNC_LEAGUE_ROSTER', 'REFRESH_SLOT_STATUS', 'REFRESH_EVENT_STATUS', 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', 'CLOSE_SEASON_CHAMPIONSHIP_YEARS', 'REOPEN_EVENT_CONTESTS', 'SCORE_GAME_PLAYERS', 'SYNC_EVENT_BOX_SCORES', 'RATE_LEAGUE_PLAYERS', 'VOID_UNPLAYED_GAME_PICKS', 'BACKFILL_RATING_BOX_SCORES', 'SETTLE_SLOT_CONTESTS', 'SETTLE_CONTEST', 'RECHECK_EVENT_REMINDERS', 'RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS', 'CONTEST_RESULTS_CORRECTED_EMAILS', 'REFRESH_SEASON_COMPETITION_STATUS', 'REFRESH_SEASON_PHASE_STATUS');
ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType_new" USING ("type"::text::"PrismaBackgroundJobType_new");
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
ALTER TYPE "PrismaBackgroundJobType_new" RENAME TO "PrismaBackgroundJobType";
DROP TYPE "PrismaBackgroundJobType_old";

-- No status is worked out here (that would be a second copy of the rule): one refresh per Season
-- with a real Season slot runs the same rule as a slot's move, competition by competition, and its
-- moves bubble to the phases and the year close.
INSERT INTO "background_jobs" ("type", "payload", "dedupe_key", "sport_league_id", "trigger")
SELECT
  'REFRESH_SEASON_COMPETITION_STATUS',
  jsonb_build_object('of', 'SEASON', 'sportLeagueId', s."sport_league_id", 'sportLeagueSeasonId', s."id"),
  'REFRESH_SEASON_COMPETITION_STATUS:SEASON:' || s."id",
  s."sport_league_id",
  'SYSTEM'
FROM "sport_league_seasons" s
WHERE EXISTS (
  SELECT 1 FROM "sport_league_season_competition_slots" slot
  WHERE slot."sport_league_season_id" = s."id" AND slot."is_test_data" = false
)
ON CONFLICT ("dedupe_key") DO NOTHING;
