-- Slice 15.d (#2192): the selection type becomes the contest type, one enum with one value per
-- contest we offer. A rename, never a drop, so every row keeps its value.

ALTER TYPE "PrismaSelectionType" RENAME TO "PrismaContestType";

ALTER TABLE "contests" RENAME COLUMN "selection_type" TO "contest_type";
ALTER TABLE "contest_config_templates" RENAME COLUMN "selection_type" TO "contest_type";

-- The template's key follows the column; the one-default partial index names no column, and
-- Postgres carries the renamed column into it.
ALTER INDEX "contest_config_templates_sport_league_id_selection_type_tem_key" RENAME TO "contest_config_templates_sport_league_id_contest_type_templ_key";

-- The rules a template and a contest configuration store name their type under the same key the
-- API reads, so the key in their JSON follows the rename too.
UPDATE "contest_config_templates"
SET "config_json" = ("config_json" - 'selectionType') || jsonb_build_object('contestType', "config_json" -> 'selectionType')
WHERE "config_json" ? 'selectionType';
UPDATE "contest_configurations"
SET "config_json" = ("config_json" - 'selectionType') || jsonb_build_object('contestType', "config_json" -> 'selectionType')
WHERE "config_json" ? 'selectionType';
