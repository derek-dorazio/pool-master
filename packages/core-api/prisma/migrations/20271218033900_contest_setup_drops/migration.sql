-- Slice 15c (#2051): contest setup drops. Each fact keeps one home:
-- * a contest's format follows from its selection type, so neither the contest nor its template
--   stores it;
-- * the configuration's selection type copied the contest's;
-- * the configuration's template version and the template's schema version were never checked.
-- A template is keyed by (sport league, selection type, template key); one default per
-- (sport league, selection type) stays the partial unique index it already is.

DROP INDEX "contest_config_templates_sport_league_id_template_key_key";
CREATE UNIQUE INDEX "contest_config_templates_sport_league_id_selection_type_tem_key" ON "contest_config_templates"("sport_league_id", "selection_type", "template_key");

ALTER TABLE "contest_config_templates" DROP COLUMN "contest_type", DROP COLUMN "schema_version";
ALTER TABLE "contest_configurations" DROP COLUMN "selection_type", DROP COLUMN "template_version";
ALTER TABLE "contests" DROP COLUMN "contest_format";

-- No column holds a contest format any more; the domain enum stays, derived from the selection type.
DROP TYPE "PrismaContestFormat";
