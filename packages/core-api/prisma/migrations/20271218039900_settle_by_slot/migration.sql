-- League model 18.A (#2017): a contest settles when a covered slot finishes, not when its event
-- does. The event-finished settle job goes; a finished slot queues one job that fans out a settle
-- job per contest covering it. A settle-event job still waiting at deploy goes with its value; such a
-- job runs within seconds of its event finishing, so none is expected. A contest one leaves
-- unsettled settles when another of its covered slots finishes; one whose last covered slot had
-- already finished stays unsettled until a root admin re-settles that slot (18.B).
DELETE FROM "background_jobs" WHERE "type" = 'SETTLE_SPORT_EVENT_CONTESTS';
CREATE TYPE "PrismaBackgroundJobType_new" AS ENUM ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'SETTLE_GAME_CONTESTS', 'REBUILD_LEADERBOARDS', 'CONTEST_REOPENED_EMAILS', 'SYNC_LEAGUE_EVENTS', 'RELEASE_SPORT_EVENT', 'SYNC_EVENT_GAMES_AND_TIERS', 'ACTIVATE_EVENT_CONTESTS', 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS', 'SYNC_LEAGUE_ROSTER', 'REFRESH_SLOT_STATUS', 'REFRESH_EVENT_STATUS', 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', 'CLOSE_SEASON_CHAMPIONSHIP_YEARS', 'REOPEN_EVENT_CONTESTS', 'SCORE_GAME_PLAYERS', 'SYNC_EVENT_BOX_SCORES', 'RATE_LEAGUE_PLAYERS', 'VOID_UNPLAYED_GAME_PICKS', 'BACKFILL_RATING_BOX_SCORES', 'SETTLE_SLOT_CONTESTS', 'SETTLE_CONTEST');
ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType_new" USING ("type"::text::"PrismaBackgroundJobType_new");
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
ALTER TYPE "PrismaBackgroundJobType_new" RENAME TO "PrismaBackgroundJobType";
DROP TYPE "PrismaBackgroundJobType_old";
