-- #2677: a sync finding keeps why it was raised as a typed reason, apart from the feed's own name.
CREATE TYPE "PrismaProviderSyncFindingReason" AS ENUM ('POSITION_NOT_AT_TARGET', 'CONFERENCE_NOT_AT_TARGET', 'DIVISION_NOT_AT_TARGET', 'SEASON_NOT_AT_TARGET', 'SLOT_NOT_AT_TARGET', 'SEED_GROUP_NOT_AT_TARGET', 'SCORED_FORMAT_NOT_AT_TARGET', 'SESSION_TYPE_NOT_AT_TARGET', 'TEAM_NOT_AT_TARGET', 'EVENT_NOT_AT_TARGET', 'PLAYER_NOT_AT_TARGET', 'GAME_TEAM_ID_MISSING', 'GAME_DATE_MISSING', 'GAME_SHARED', 'GAME_NONE_ON_DAY', 'GAME_AMBIGUOUS_ON_DAY', 'SLOT_GAME_NOT_MATCHED');

ALTER TABLE "provider_sync_findings"
  ADD COLUMN "reason" "PrismaProviderSyncFindingReason",
  ADD COLUMN "reason_count" INTEGER;

-- The names the re-map wrote were sentences of ours, not the feed's: a re-map finding names no
-- feed value, and an unmatched new-feed player keeps the feed's name without our team suffix.
-- The next re-map run writes each finding's reason again.
UPDATE "provider_sync_findings" SET "provider_value_name" = NULL
  WHERE "kind" IN ('REMAP_MAPPING_MISSING', 'REMAP_GAME_UNMATCHED');
-- The team suffix is cut only where it names a team of the finding's league, so a player's own
-- bracket ("Smith (Jr.)") stays. A suffix spelt differently from our team name also stays: an
-- extra word on a WARNING, never a cut name.
UPDATE "provider_sync_findings" AS f SET "provider_value_name" = regexp_replace(f."provider_value_name", ' \([^)]*\)$', '')
  WHERE f."kind" = 'REMAP_PLAYER_UNMATCHED' AND f."provider_value_name" IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM "participants" AS p
      WHERE p."sport_league_id" = f."sport_league_id" AND p."participant_type" = 'TEAM'
        AND f."provider_value_name" LIKE '% (' || p."name" || ')'
    );
-- A roster team the feed named nothing for got "<player>'s team"; it has no feed name.
UPDATE "provider_sync_findings" SET "provider_value_name" = NULL
  WHERE "kind" = 'UNMAPPED_PARTICIPANT' AND "provider_value_name" LIKE '%''s team';
