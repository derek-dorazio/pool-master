-- #2670: a contest picking players settles only after each Game it covers has had a box score
-- read begun after the Game was final; a provider league says how long that wait may run before
-- a root admin is told.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'FINAL_BOX_SCORE_MISSING' AFTER 'STATS_CHANGED_AFTER_SETTLEMENT';

ALTER TABLE "sport_event_round_match_games" ADD COLUMN "final_box_score_at" TIMESTAMPTZ;

ALTER TABLE "provider_leagues" ADD COLUMN "final_box_score_wait_minutes" INTEGER NOT NULL DEFAULT 120;
