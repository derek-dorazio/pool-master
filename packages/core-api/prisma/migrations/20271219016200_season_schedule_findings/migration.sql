-- #2644 PR C: two findings that keep a Season's all-slots cups from waiting unseen.
-- SEASON_SCHEDULE_NOT_COMPLETE: every slot an event plays in the Season has started or finished,
-- and no source has stated its schedule complete. It names the Season in a column of its own.
-- SLOT_NOT_PLAYED: a real Season slot no event plays, still SCHEDULED after its fed end. It names
-- the slot in the existing season_slot_id column.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SEASON_SCHEDULE_NOT_COMPLETE';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SLOT_NOT_PLAYED';

-- AlterTable
ALTER TABLE "provider_sync_findings" ADD COLUMN "sport_league_season_id" UUID;

-- Set for SEASON_SCHEDULE_NOT_COMPLETE and for no other kind. The kind is compared as text: a value
-- added above cannot be used as the enum in the same transaction.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_season_check"
  CHECK (("kind"::text = 'SEASON_SCHEDULE_NOT_COMPLETE') = ("sport_league_season_id" IS NOT NULL));

-- CreateIndex
CREATE INDEX "provider_sync_findings_season_idx" ON "provider_sync_findings"("sport_league_id", "sport_league_season_id");

-- AddForeignKey: through the league, so the Season is the finding's league's own.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_league_season_id_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The Season joins the subject.
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id", "admin_override_id", "sport_league_competition_id", "sport_league_season_id") NULLS NOT DISTINCT;
