-- #3077 (epic #3074): works out the lock times of every event with a slot still to finish, so the
-- locks exist before anything reads them (#3078).
-- One lock refresh per event with a slot still to finish. Finished slots never take entries again,
-- so they need no lock. Running it twice queues nothing new (dedupe key).
INSERT INTO "background_jobs" ("type", "payload", "status", "dedupe_key", "sport_event_id", "trigger")
SELECT DISTINCT
  'REFRESH_EVENT_LOCKS'::"PrismaBackgroundJobType",
  jsonb_build_object('sportEventId', es."sport_event_id"),
  'QUEUED'::"PrismaBackgroundJobStatus",
  'REFRESH_EVENT_LOCKS:' || es."sport_event_id",
  es."sport_event_id",
  'SYSTEM'::"PrismaJobTrigger"
FROM "sport_event_slots" es
JOIN "sport_league_season_competition_slots" ss ON ss."id" = es."sport_league_season_competition_slot_id"
WHERE ss."status" NOT IN ('COMPLETED', 'CANCELLED')
ON CONFLICT ("dedupe_key") DO NOTHING;
