-- #2678: a provider's game id is unique within one league's provider mapping, never across
-- leagues. Each Game's mapping moves from its Provider to its league's mapping of that provider.

-- DropForeignKey
ALTER TABLE "sport_event_round_match_game_provider_mappings" DROP CONSTRAINT "sport_event_round_match_game_provider_mappings_provider_id_fkey";

-- DropIndex
DROP INDEX "sport_event_round_match_game_provider_mappings_provider_id__key";

-- DropIndex
DROP INDEX "sport_event_round_match_game_provider_mappings_sport_event__key";

-- AlterTable
ALTER TABLE "sport_event_round_match_game_provider_mappings"
ADD COLUMN     "sport_league_id" UUID,
ADD COLUMN     "sport_league_provider_mapping_id" UUID;

-- Backfill: each Game's league is its event's; its mapping is the one the code reads and writes
-- ids at: the league's selected mapping where it is of the row's provider, else the league's
-- mapping of that provider (a league that selects none has at most one). An old provider's ids,
-- in a league that switched vendor, go to the league's earliest mapping of that provider, where
-- nothing reads them; a re-map back writes them again.
UPDATE "sport_event_round_match_game_provider_mappings" AS m
SET "sport_league_id" = e."sport_league_id",
    "sport_league_provider_mapping_id" = (
      SELECT slpm."id"
      FROM "sport_league_provider_mappings" AS slpm
      JOIN "provider_leagues" AS pl ON pl."id" = slpm."provider_league_id"
      JOIN "sport_leagues" AS sl ON sl."id" = slpm."sport_league_id"
      WHERE slpm."sport_league_id" = e."sport_league_id" AND pl."provider_id" = m."provider_id"
      ORDER BY (slpm."id" = sl."selected_provider_mapping_id") DESC, slpm."created_at", slpm."id"
      LIMIT 1
    )
FROM "sport_event_round_match_games" AS g
JOIN "sport_events" AS e ON e."id" = g."sport_event_id"
WHERE g."id" = m."sport_event_round_match_game_id";

-- An id whose league no longer maps its provider has no feed to come from: it is dropped.
DELETE FROM "sport_event_round_match_game_provider_mappings" WHERE "sport_league_provider_mapping_id" IS NULL;

ALTER TABLE "sport_event_round_match_game_provider_mappings"
ALTER COLUMN "sport_league_id" SET NOT NULL,
ALTER COLUMN "sport_league_provider_mapping_id" SET NOT NULL,
DROP COLUMN "provider_id";

-- CreateIndex
CREATE INDEX "game_provider_mappings_mapping_idx" ON "sport_event_round_match_game_provider_mappings"("sport_league_id", "sport_league_provider_mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "game_provider_mappings_game_key" ON "sport_event_round_match_game_provider_mappings"("sport_league_provider_mapping_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "game_provider_mappings_game_mapping_key" ON "sport_event_round_match_game_provider_mappings"("sport_event_round_match_game_id", "sport_league_provider_mapping_id");

-- AddForeignKey
ALTER TABLE "sport_event_round_match_game_provider_mappings" ADD CONSTRAINT "game_provider_mappings_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
