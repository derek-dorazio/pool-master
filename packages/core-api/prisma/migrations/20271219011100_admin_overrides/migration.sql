-- #3281 (epic #3280): a value a root admin entered that an automatic writer also writes is one
-- AdminOverride row, keyed by our own row. It replaces the hold by a waived finding (a Game's
-- kickoff under a waived GAME_KICKOFF_MISSING, a Game's periods under a waived
-- PERIOD_SCORES_DISAGREE), which was keyed by the provider's game id and lost on a provider switch.

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideFact" AS ENUM ('GAME_KICKOFF', 'GAME_PERIOD_SCORES');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideKind" AS ENUM ('FILL', 'CORRECTION');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideStatus" AS ENUM ('OPEN', 'KEPT_OVER_FEED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PrismaAdminOverrideCloseReason" AS ENUM ('FEED_STATED', 'FEED_AGREED', 'RELEASED_BY_ADMIN', 'SUPERSEDED_BY_ADMIN');

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'FEED_DISAGREES_WITH_OVERRIDE';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'ADMIN_FILL_REPLACED';

-- CreateTable
CREATE TABLE "admin_overrides" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fact" "PrismaAdminOverrideFact" NOT NULL,
    "kind" "PrismaAdminOverrideKind" NOT NULL,
    "status" "PrismaAdminOverrideStatus" NOT NULL DEFAULT 'OPEN',
    "sport_event_round_match_game_id" UUID,
    "sport_event_round_match_game_side_result_id" UUID,
    "entered_by_user_id" UUID,
    "entered_at" TIMESTAMPTZ NOT NULL,
    "note" TEXT NOT NULL,
    "kept_by_user_id" UUID,
    "kept_at" TIMESTAMPTZ,
    "kept_note" TEXT,
    "kept_against_feed_value" JSONB,
    "held_feed_value" JSONB,
    "held_feed_value_at" TIMESTAMPTZ,
    "closed_value" JSONB,
    "closed_at" TIMESTAMPTZ,
    "close_reason" "PrismaAdminOverrideCloseReason",
    "closed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "admin_overrides_pkey" PRIMARY KEY ("id")
);

-- Exactly one subject key is set, and it is the one the fact names. The pairing is also
-- `ADMIN_OVERRIDE_SUBJECT_KEYS` in code, which a data integration test holds against these checks.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_one_subject"
  CHECK (num_nonnulls("sport_event_round_match_game_id", "sport_event_round_match_game_side_result_id") = 1);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_kickoff_subject"
  CHECK (("fact" = 'GAME_KICKOFF') = ("sport_event_round_match_game_id" IS NOT NULL));
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_period_scores_subject"
  CHECK (("fact" = 'GAME_PERIOD_SCORES') = ("sport_event_round_match_game_side_result_id" IS NOT NULL));

-- An entry always says why.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_note_required" CHECK (length(btrim("note")) > 0);

-- Only a correction is kept over the feed, and a kept row says when, why and against which value.
-- The kept fields stay as history once the feed sends a new value and the row goes back to OPEN.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_kept_fields"
  CHECK ("status" <> 'KEPT_OVER_FEED' OR ("kind" = 'CORRECTION' AND "kept_at" IS NOT NULL AND "kept_note" IS NOT NULL AND length(btrim("kept_note")) > 0 AND "kept_against_feed_value" IS NOT NULL));

-- A closed row says when and why, and a standing one says neither.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_closed_fields"
  CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL) AND ("status" = 'CLOSED') = ("close_reason" IS NOT NULL));

-- The feed holds nothing against a fill: its first value replaces it.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_fill_holds_no_feed_value"
  CHECK ("kind" <> 'FILL' OR "held_feed_value" IS NULL);
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_held_feed_value_at"
  CHECK (("held_feed_value" IS NULL) = ("held_feed_value_at" IS NULL));

-- A standing override never carries its own value: the fact's column does.
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_closed_value_only_closed"
  CHECK ("status" = 'CLOSED' OR "closed_value" IS NULL);

-- One standing override per fact and subject; closed rows are history and may be many.
CREATE UNIQUE INDEX "admin_overrides_standing_game_key" ON "admin_overrides"("fact", "sport_event_round_match_game_id")
  WHERE "status" <> 'CLOSED' AND "sport_event_round_match_game_id" IS NOT NULL;
CREATE UNIQUE INDEX "admin_overrides_standing_side_result_key" ON "admin_overrides"("fact", "sport_event_round_match_game_side_result_id")
  WHERE "status" <> 'CLOSED' AND "sport_event_round_match_game_side_result_id" IS NOT NULL;

-- CreateIndex
CREATE INDEX "admin_overrides_sport_event_round_match_game_id_fact_idx" ON "admin_overrides"("sport_event_round_match_game_id", "fact");

-- CreateIndex
CREATE INDEX "admin_overrides_side_result_fact_idx" ON "admin_overrides"("sport_event_round_match_game_side_result_id", "fact");

-- CreateIndex: each user key is indexed, so deleting a user never scans this table to clear it
CREATE INDEX "admin_overrides_entered_by_user_id_idx" ON "admin_overrides"("entered_by_user_id");

-- CreateIndex
CREATE INDEX "admin_overrides_kept_by_user_id_idx" ON "admin_overrides"("kept_by_user_id");

-- CreateIndex
CREATE INDEX "admin_overrides_closed_by_user_id_idx" ON "admin_overrides"("closed_by_user_id");

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_round_match_game_id_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_side_result_fkey" FOREIGN KEY ("sport_event_round_match_game_side_result_id") REFERENCES "sport_event_round_match_game_side_results"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_entered_by_user_id_fkey" FOREIGN KEY ("entered_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_kept_by_user_id_fkey" FOREIGN KEY ("kept_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The two new finding kinds are about one override: it joins the finding's subject.
-- AlterTable
ALTER TABLE "provider_sync_findings" ADD COLUMN "admin_override_id" UUID;

-- CreateIndex
CREATE INDEX "provider_sync_findings_admin_override_id_idx" ON "provider_sync_findings"("admin_override_id");

-- AddForeignKey
ALTER TABLE "provider_sync_findings" ADD CONSTRAINT "provider_sync_findings_admin_override_id_fkey" FOREIGN KEY ("admin_override_id") REFERENCES "admin_overrides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id", "admin_override_id") NULLS NOT DISTINCT;

-- The data move. A hold was a WAIVED finding at each Provider mapping the Game, in the admin's
-- name; a Game is found from the finding's event, Provider and provider game id.
--
-- A waived GAME_KICKOFF_MISSING becomes one FILL on the Game, with the waiver's who, when and note,
-- and the finding resolves: the Game has its kickoff, and the override now says whose it is. The
-- feed's first timed kickoff replaces a fill as it replaced the held kickoff.
WITH holds AS (
  SELECT DISTINCT ON (game."id") game."id" AS "game_id", finding."status_changed_by_user_id", finding."status_changed_at", finding."waive_note"
  FROM "provider_sync_findings" finding
  JOIN "provider_leagues" provider_league ON provider_league."provider_id" = finding."provider_id"
  JOIN "sport_league_provider_mappings" league_mapping ON league_mapping."provider_league_id" = provider_league."id" AND league_mapping."sport_league_id" = finding."sport_league_id"
  JOIN "sport_event_round_match_game_provider_mappings" game_mapping
    ON game_mapping."sport_league_provider_mapping_id" = league_mapping."id" AND game_mapping."external_id" = finding."provider_value"
  JOIN "sport_event_round_match_games" game ON game."id" = game_mapping."sport_event_round_match_game_id" AND game."sport_event_id" = finding."sport_event_id"
  WHERE finding."kind" = 'GAME_KICKOFF_MISSING' AND finding."status" = 'WAIVED'
  ORDER BY game."id", finding."status_changed_at"
)
INSERT INTO "admin_overrides" ("fact", "kind", "sport_event_round_match_game_id", "entered_by_user_id", "entered_at", "note", "updated_at")
SELECT 'GAME_KICKOFF', 'FILL', "game_id", "status_changed_by_user_id", "status_changed_at", "waive_note", CURRENT_TIMESTAMP FROM holds;

UPDATE "provider_sync_findings" SET "status" = 'RESOLVED', "status_changed_at" = CURRENT_TIMESTAMP, "status_changed_by_user_id" = NULL, "updated_at" = CURRENT_TIMESTAMP
WHERE "kind" = 'GAME_KICKOFF_MISSING' AND "status" = 'WAIVED';

-- A waived PERIOD_SCORES_DISAGREE becomes one CORRECTION per side of the Game that has period
-- rows. What the feed says against it is not known here, so `held_feed_value` stays null until the
-- next scores sync states it: a side the feed agrees with closes as agreed on that run, and one it
-- differs on is held and flagged then. The finding resolves: the hold is the override now.
WITH holds AS (
  SELECT DISTINCT ON (side_result."id") side_result."id" AS "side_result_id", finding."status_changed_by_user_id", finding."status_changed_at", finding."waive_note"
  FROM "provider_sync_findings" finding
  JOIN "provider_leagues" provider_league ON provider_league."provider_id" = finding."provider_id"
  JOIN "sport_league_provider_mappings" league_mapping ON league_mapping."provider_league_id" = provider_league."id" AND league_mapping."sport_league_id" = finding."sport_league_id"
  JOIN "sport_event_round_match_game_provider_mappings" game_mapping
    ON game_mapping."sport_league_provider_mapping_id" = league_mapping."id" AND game_mapping."external_id" = finding."provider_value"
  JOIN "sport_event_round_match_games" game ON game."id" = game_mapping."sport_event_round_match_game_id" AND game."sport_event_id" = finding."sport_event_id"
  JOIN "sport_event_round_match_game_side_results" side_result ON side_result."sport_event_round_match_game_id" = game."id"
  WHERE finding."kind" = 'PERIOD_SCORES_DISAGREE' AND finding."status" = 'WAIVED'
    AND EXISTS (SELECT 1 FROM "sport_event_round_match_game_side_result_period_scores" period WHERE period."sport_event_round_match_game_side_result_id" = side_result."id")
  ORDER BY side_result."id", finding."status_changed_at"
)
INSERT INTO "admin_overrides" ("fact", "kind", "sport_event_round_match_game_side_result_id", "entered_by_user_id", "entered_at", "note", "updated_at")
SELECT 'GAME_PERIOD_SCORES', 'CORRECTION', "side_result_id", "status_changed_by_user_id", "status_changed_at", "waive_note", CURRENT_TIMESTAMP FROM holds;

UPDATE "provider_sync_findings" SET "status" = 'RESOLVED', "status_changed_at" = CURRENT_TIMESTAMP, "status_changed_by_user_id" = NULL, "updated_at" = CURRENT_TIMESTAMP
WHERE "kind" = 'PERIOD_SCORES_DISAGREE' AND "status" = 'WAIVED';
