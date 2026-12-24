-- #3833: every fed result the scores write does not take, and that differs from the stored one, is
-- raised as one finding kind. #3798's FEED_CORRECTION_PAST_WINDOW (a whole batch past the event's
-- correction window, event-level) becomes FEED_RESULT_NOT_APPLIED; a final the write refuses for
-- one match is raised on that match, with why as its reason.
ALTER TYPE "PrismaProviderSyncFindingKind" RENAME VALUE 'FEED_CORRECTION_PAST_WINDOW' TO 'FEED_RESULT_NOT_APPLIED';

-- Why the write refused a match's final: the match's winner or loser already played a next match
-- with a result or scores; the match's teams are not both known; the final's scores cannot be saved.
ALTER TYPE "PrismaProviderSyncFindingReason" ADD VALUE 'RESULT_LOCKED_BY_NEXT_MATCH';
ALTER TYPE "PrismaProviderSyncFindingReason" ADD VALUE 'MATCH_SIDES_NOT_SET';
ALTER TYPE "PrismaProviderSyncFindingReason" ADD VALUE 'MATCH_RESULT_INVALID';

-- The match column: required for SERIES_GAMES_DO_NOT_FIT, optional for FEED_RESULT_NOT_APPLIED (a
-- refused match's final names its match, a refused batch none), and null for every other kind. The
-- kind is compared as text, as the check it replaces does.
ALTER TABLE "provider_sync_findings" DROP CONSTRAINT "provider_sync_findings_series_match_check";
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_series_match_check"
  CHECK (
    ("kind"::text <> 'SERIES_GAMES_DO_NOT_FIT' OR "sport_event_round_match_id" IS NOT NULL)
    AND ("kind"::text IN ('SERIES_GAMES_DO_NOT_FIT', 'FEED_RESULT_NOT_APPLIED') OR "sport_event_round_match_id" IS NULL)
  );
