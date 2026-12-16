-- #3398: a SEED_GROUP_UNMAPPED finding names the competition whose seed load raised it. A feed
-- group value is unique per competition since #3386, so a finding with no competition could be
-- resolved by another competition's load while its own group still had no row.
--
-- The kind's existing rows are deleted, with no backfill: none says which competition's load raised
-- it, and the next seed load of each competition raises its own again.
DELETE FROM "provider_sync_findings" WHERE "kind" = 'SEED_GROUP_UNMAPPED';

-- AlterTable
ALTER TABLE "provider_sync_findings" ADD COLUMN "sport_league_competition_id" UUID;

-- Set for SEED_GROUP_UNMAPPED and for no other kind.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_competition_check"
  CHECK (("kind" = 'SEED_GROUP_UNMAPPED') = ("sport_league_competition_id" IS NOT NULL));

-- CreateIndex
CREATE INDEX "provider_sync_findings_competition_idx" ON "provider_sync_findings"("sport_league_id", "sport_league_competition_id");

-- AddForeignKey: through the league, so the competition is the finding's league's own.
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_sport_league_competition_id_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The competition joins the subject.
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id", "admin_override_id", "sport_league_competition_id") NULLS NOT DISTINCT;
