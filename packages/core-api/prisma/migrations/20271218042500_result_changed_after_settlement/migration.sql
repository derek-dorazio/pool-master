-- 18.B: a Match's result corrected after its Season slot completed, raised for a root admin to re-settle.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'RESULT_CHANGED_AFTER_SETTLEMENT';

-- A stats-after-settlement finding names its Game's Season slot (18.B), the slot a root admin
-- re-settles. Each stored one is backfilled from its Game, found by the provider's game id it
-- keeps; one whose Game is gone names no slot and stays as it was, for a root admin to resolve.
UPDATE "provider_sync_findings" AS f
SET "season_slot_id" = es."sport_league_season_competition_slot_id"
FROM "sport_event_round_match_game_provider_mappings" AS m
JOIN "sport_event_round_match_games" AS g ON g."id" = m."sport_event_round_match_game_id"
JOIN "sport_event_slots" AS es ON es."sport_event_id" = g."sport_event_id" AND es."id" = g."sport_event_slot_id"
WHERE f."kind" = 'STATS_CHANGED_AFTER_SETTLEMENT'
  AND f."season_slot_id" IS NULL
  AND m."provider_id" = f."provider_id"
  AND m."external_id" = f."provider_value"
  AND g."sport_event_id" = f."sport_event_id";
