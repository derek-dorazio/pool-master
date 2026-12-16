-- #3288 (epic #3280, slice 5a-2): a sport league selects the provider mapping each sync kind reads.
-- One row per kind synced replaces the league's one selected mapping.

CREATE TABLE "sport_league_sync_providers" (
    "sport_league_id" UUID NOT NULL,
    "sync_kind" "PrismaProviderSyncKind" NOT NULL,
    "sport_league_provider_mapping_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_sync_providers_pkey" PRIMARY KEY ("sport_league_id","sync_kind")
);

CREATE INDEX "sport_league_sync_providers_mapping_idx" ON "sport_league_sync_providers"("sport_league_id", "sport_league_provider_mapping_id");

ALTER TABLE "sport_league_sync_providers" ADD CONSTRAINT "sport_league_sync_providers_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sport_league_sync_providers" ADD CONSTRAINT "sport_league_sync_providers_mapping_fkey" FOREIGN KEY ("sport_league_id", "sport_league_provider_mapping_id") REFERENCES "sport_league_provider_mappings"("sport_league_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Each synced league keeps its provider for the kinds its sync runs today: the events, each
-- event's field and its scores always; the roster where the mapping names a position code
-- (#2025); the box scores where the league offers a contest picking players (#2026).
INSERT INTO "sport_league_sync_providers" ("sport_league_id", "sync_kind", "sport_league_provider_mapping_id", "updated_at")
SELECT sl."id", kind."sync_kind", sl."selected_provider_mapping_id", CURRENT_TIMESTAMP
FROM "sport_leagues" sl
CROSS JOIN (VALUES ('EVENTS'::"PrismaProviderSyncKind"), ('FIELD'), ('SCORES')) AS kind("sync_kind")
WHERE sl."selected_provider_mapping_id" IS NOT NULL;

INSERT INTO "sport_league_sync_providers" ("sport_league_id", "sync_kind", "sport_league_provider_mapping_id", "updated_at")
SELECT sl."id", 'ROSTER', sl."selected_provider_mapping_id", CURRENT_TIMESTAMP
FROM "sport_leagues" sl
WHERE sl."selected_provider_mapping_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "sport_league_position_provider_mappings" p
    WHERE p."sport_league_provider_mapping_id" = sl."selected_provider_mapping_id"
  );

INSERT INTO "sport_league_sync_providers" ("sport_league_id", "sync_kind", "sport_league_provider_mapping_id", "updated_at")
SELECT sl."id", 'BOX_SCORES', sl."selected_provider_mapping_id", CURRENT_TIMESTAMP
FROM "sport_leagues" sl
WHERE sl."selected_provider_mapping_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "contest_config_templates" t
    WHERE t."sport_league_id" = sl."id" AND t."contest_type" = 'CLUTCH_CARD' AND t."active"
  );

ALTER TABLE "sport_leagues" DROP CONSTRAINT "sport_leagues_id_selected_provider_mapping_id_fkey";
DROP INDEX "sport_leagues_id_selected_provider_mapping_id_key";
ALTER TABLE "sport_leagues" DROP COLUMN "selected_provider_mapping_id";
