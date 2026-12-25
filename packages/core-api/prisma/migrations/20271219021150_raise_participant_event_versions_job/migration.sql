-- RAISE_PARTICIPANT_EVENT_VERSIONS (#3910): the job that gives every event whose field holds a
-- participant a new schedule version once a name a board shows of them changed, queued by the
-- participant writers' domain event, so a kept leaderboard never shows an old name.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RAISE_PARTICIPANT_EVENT_VERSIONS';
