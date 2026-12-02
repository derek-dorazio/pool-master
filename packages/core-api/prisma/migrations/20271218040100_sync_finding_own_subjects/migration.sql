-- A sync finding about one of our own rows names it by a typed column (#2347): the team of a
-- PLAYER_RATING_HISTORY_MISSING finding by participant_id, the Season slot of a
-- TIEBREAKER_GAME_REPLACED or SLOT_CHANGED_AFTER_COMPLETED finding by season_slot_id.
-- provider_value goes back to holding only what a feed sent. Each key is scoped to the finding's
-- league, so the database keeps a finding's team or slot in its own league.
ALTER TABLE "provider_sync_findings"
  ADD COLUMN "participant_id" UUID,
  ADD COLUMN "season_slot_id" UUID;

ALTER TABLE "provider_sync_findings"
  ADD CONSTRAINT "provider_sync_findings_participant_id_fkey"
  FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "provider_sync_findings"
  ADD CONSTRAINT "provider_sync_findings_season_slot_id_fkey"
  FOREIGN KEY ("sport_league_id", "season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "provider_sync_findings_participant_id_idx" ON "provider_sync_findings"("participant_id");
CREATE INDEX "provider_sync_findings_season_slot_id_idx" ON "provider_sync_findings"("season_slot_id");

-- A rating finding's team moves from provider_value to participant_id, whatever its status. One
-- whose team is gone (or is not of its league) would have been deleted with it under the new key,
-- so it is deleted here.
UPDATE "provider_sync_findings" AS f
SET "participant_id" = p."id", "provider_value" = NULL, "provider_value_name" = NULL
FROM "participants" AS p
WHERE f."kind" = 'PLAYER_RATING_HISTORY_MISSING' AND p."id"::text = f."provider_value" AND p."sport_league_id" = f."sport_league_id";
DELETE FROM "provider_sync_findings" WHERE "kind" = 'PLAYER_RATING_HISTORY_MISSING' AND "participant_id" IS NULL;

-- A slot finding stored before this names only its event, and its slot cannot be told from what
-- is stored: the open ones resolve, and a slot still in that state raises its own on its next refresh.
UPDATE "provider_sync_findings"
SET "status" = 'RESOLVED', "status_changed_at" = NOW(), "status_changed_by_user_id" = NULL
WHERE "kind" IN ('TIEBREAKER_GAME_REPLACED', 'SLOT_CHANGED_AFTER_COMPLETED') AND "status" = 'OPEN' AND "season_slot_id" IS NULL;

-- The two columns join the subject: two slots of one event are two findings.
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "sync_kind", "participant_id", "season_slot_id") NULLS NOT DISTINCT;
