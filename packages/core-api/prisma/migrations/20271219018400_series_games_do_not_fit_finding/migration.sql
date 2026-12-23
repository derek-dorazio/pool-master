-- #3656: a best-of series whose Games, as the feed states them, do not fit it: more decided games
-- than it can have, in play or decided, or a decided series they leave with no winner. The finding
-- names our series match in a column of its own, so it is about our row, not one of its Games.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SERIES_GAMES_DO_NOT_FIT';

-- AlterTable
ALTER TABLE "provider_sync_findings" ADD COLUMN "sport_event_round_match_id" UUID;

-- Set for SERIES_GAMES_DO_NOT_FIT and for no other kind. The kind is compared as text: a value
-- added above cannot be used as the enum in the same transaction.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_series_match_check"
  CHECK (("kind"::text = 'SERIES_GAMES_DO_NOT_FIT') = ("sport_event_round_match_id" IS NOT NULL));

-- CreateIndex
CREATE INDEX "provider_sync_findings_series_match_idx" ON "provider_sync_findings"("sport_event_id", "sport_event_round_match_id");
-- It starts with the event, so it serves an event's findings too: the event's own index goes.
DROP INDEX "provider_sync_findings_sport_event_id_idx";

-- AddForeignKey: through the event, so the match is the finding's event's own. A finding is no
-- one's entry and means nothing without its match, so it goes with it.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_event_round_match_id_fkey" FOREIGN KEY ("sport_event_id", "sport_event_round_match_id") REFERENCES "sport_event_round_matches"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The match joins the subject.
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id", "admin_override_id", "sport_league_competition_id", "sport_league_season_id", "sport_event_round_match_id") NULLS NOT DISTINCT;
