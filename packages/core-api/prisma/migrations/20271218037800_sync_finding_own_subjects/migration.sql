-- A sync finding about one of our own rows names it by a typed column (#2347): the team of a
-- PLAYER_RATING_HISTORY_MISSING finding by participant_id, the Season slot of a
-- TIEBREAKER_GAME_REPLACED or SLOT_CHANGED_AFTER_COMPLETED finding by season_slot_id.
-- provider_value goes back to holding only what a feed sent.
ALTER TABLE "provider_sync_findings"
  ADD COLUMN "participant_id" UUID,
  ADD COLUMN "season_slot_id" UUID;

ALTER TABLE "provider_sync_findings"
  ADD CONSTRAINT "provider_sync_findings_participant_id_fkey"
  FOREIGN KEY ("participant_id") REFERENCES "participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "provider_sync_findings"
  ADD CONSTRAINT "provider_sync_findings_season_slot_id_fkey"
  FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "provider_sync_findings_participant_id_idx" ON "provider_sync_findings"("participant_id");
CREATE INDEX "provider_sync_findings_season_slot_id_idx" ON "provider_sync_findings"("season_slot_id");

-- A rating finding's team moves from provider_value to participant_id, whatever its status. One
-- whose team is gone would have been deleted with it under the new key, so it is deleted here.
UPDATE "provider_sync_findings" AS f
SET "participant_id" = p."id", "provider_value" = NULL, "provider_value_name" = NULL
FROM "participants" AS p
WHERE f."kind" = 'PLAYER_RATING_HISTORY_MISSING' AND p."id"::text = f."provider_value";
DELETE FROM "provider_sync_findings" WHERE "kind" = 'PLAYER_RATING_HISTORY_MISSING' AND "participant_id" IS NULL;

-- A slot finding stored before this names only its event, and its slot cannot be told from what
-- is stored: the open ones resolve, and a slot still in that state raises its own on its next refresh.
UPDATE "provider_sync_findings"
SET "status" = 'RESOLVED', "status_changed_at" = NOW(), "status_changed_by_user_id" = NULL
WHERE "kind" IN ('TIEBREAKER_GAME_REPLACED', 'SLOT_CHANGED_AFTER_COMPLETED') AND "status" = 'OPEN' AND "season_slot_id" IS NULL;

-- The two columns join the subject: two slots of one event are two findings.
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "sync_kind", "participant_id", "season_slot_id") NULLS NOT DISTINCT;
