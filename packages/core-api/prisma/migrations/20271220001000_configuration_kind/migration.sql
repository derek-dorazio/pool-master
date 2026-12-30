-- Whether a rules or scoring row is a contest template's or a contest's (#4044): the kind on each row,
-- the one kind each template and each contest configuration may point at, and foreign keys that
-- include it, so a template and a contest can never share a row.
-- CreateEnum
CREATE TYPE "PrismaContestConfigurationKind" AS ENUM ('TEMPLATE', 'CONTEST');

-- DropForeignKey
ALTER TABLE "contest_configurations" DROP CONSTRAINT "contest_configurations_scoring_configuration_id_fkey";

-- DropForeignKey
ALTER TABLE "contest_configurations" DROP CONSTRAINT "contest_configurations_rules_configuration_id_fkey";

-- DropForeignKey
ALTER TABLE "contest_config_templates" DROP CONSTRAINT "contest_config_templates_scoring_configuration_id_fkey";

-- DropForeignKey
ALTER TABLE "contest_config_templates" DROP CONSTRAINT "contest_config_templates_rules_configuration_id_contest_ty_fkey";

-- DropIndex
DROP INDEX "contest_config_templates_rules_configuration_id_contest_typ_key";

-- AlterTable
ALTER TABLE "contest_configurations" ADD COLUMN     "configuration_kind" "PrismaContestConfigurationKind" NOT NULL DEFAULT 'CONTEST';

-- AlterTable
ALTER TABLE "contest_config_templates" ADD COLUMN     "configuration_kind" "PrismaContestConfigurationKind" NOT NULL DEFAULT 'TEMPLATE';

-- AlterTable
-- Each row takes the kind of what points at it; a leftover row nothing points at holds nobody's rules
-- and goes, its settings rows with it.
ALTER TABLE "contest_rules_configurations" ADD COLUMN     "kind" "PrismaContestConfigurationKind";
UPDATE "contest_rules_configurations" AS configuration SET "kind" = 'TEMPLATE'
  FROM "contest_config_templates" AS template WHERE template."rules_configuration_id" = configuration."id";
UPDATE "contest_rules_configurations" AS configuration SET "kind" = 'CONTEST'
  FROM "contest_configurations" AS contest WHERE contest."rules_configuration_id" = configuration."id" AND configuration."kind" IS NULL;
DELETE FROM "contest_rules_configurations" WHERE "kind" IS NULL;
ALTER TABLE "contest_rules_configurations" ALTER COLUMN "kind" SET NOT NULL;

-- AlterTable
-- Each row takes the kind of what points at it; a leftover row nothing points at holds nobody's scoring
-- and goes, its settings rows with it.
ALTER TABLE "contest_scoring_configurations" ADD COLUMN     "kind" "PrismaContestConfigurationKind";
UPDATE "contest_scoring_configurations" AS configuration SET "kind" = 'TEMPLATE'
  FROM "contest_config_templates" AS template WHERE template."scoring_configuration_id" = configuration."id";
UPDATE "contest_scoring_configurations" AS configuration SET "kind" = 'CONTEST'
  FROM "contest_configurations" AS contest WHERE contest."scoring_configuration_id" = configuration."id" AND configuration."kind" IS NULL;
DELETE FROM "contest_scoring_configurations" WHERE "kind" IS NULL;
ALTER TABLE "contest_scoring_configurations" ALTER COLUMN "kind" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_scoring_configuration_id_configurati_key" ON "contest_configurations"("scoring_configuration_id", "configuration_kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_rules_configuration_id_configuration_key" ON "contest_configurations"("rules_configuration_id", "configuration_kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_scoring_configuration_id_configura_key" ON "contest_config_templates"("scoring_configuration_id", "configuration_kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_rules_configuration_id_configurati_key" ON "contest_config_templates"("rules_configuration_id", "configuration_kind", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_configurations_id_kind_key" ON "contest_rules_configurations"("id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "contest_rules_configurations_id_kind_contest_type_key" ON "contest_rules_configurations"("id", "kind", "contest_type");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_configurations_id_kind_key" ON "contest_scoring_configurations"("id", "kind");

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_scoring_configuration_id_configurat_fkey" FOREIGN KEY ("scoring_configuration_id", "configuration_kind") REFERENCES "contest_scoring_configurations"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_rules_configuration_id_configuratio_fkey" FOREIGN KEY ("rules_configuration_id", "configuration_kind") REFERENCES "contest_rules_configurations"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_scoring_configuration_id_configur_fkey" FOREIGN KEY ("scoring_configuration_id", "configuration_kind") REFERENCES "contest_scoring_configurations"("id", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_rules_configuration_id_configurat_fkey" FOREIGN KEY ("rules_configuration_id", "configuration_kind", "contest_type") REFERENCES "contest_rules_configurations"("id", "kind", "contest_type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The one kind each may point at.
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_configuration_kind_check" CHECK ("configuration_kind" = 'CONTEST');
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_configuration_kind_check" CHECK ("configuration_kind" = 'TEMPLATE');
