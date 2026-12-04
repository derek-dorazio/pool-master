-- Cup definitions and counting (20f, #2036). Which cups a sport league's Seasons have becomes sport
-- league data: a definition (coverage ALL_SLOTS or LISTED_SLOTS, a name kind, an agent description)
-- with the slots a LISTED_SLOTS cup covers and the contest types it counts. A template says whether
-- its contests can count in a cup at all. Each cup is keyed (league, Season, definition): existing
-- cups map to their sport league's Season Cup, and a cup no definition holds goes with its standings.

-- Cups crown by job (#2036), and a correction to a crowned cup's contest is a finding.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CROWN_DUE_CUPS';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'FLAG_CROWNED_CUP_CORRECTION';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'CUP_CHANGED_AFTER_CROWNING';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'CUP_WAITING_ON_CONTEST';

-- CreateEnum
CREATE TYPE "PrismaCupCoverage" AS ENUM ('ALL_SLOTS', 'LISTED_SLOTS');

-- CreateEnum
CREATE TYPE "PrismaCupName" AS ENUM ('SEASON', 'CLUTCH', 'MARGIN', 'MAJORS', 'GRAND_SLAM', 'NAMED');

-- AlterTable
ALTER TABLE "contest_config_templates" ADD COLUMN     "counts_in_cups" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "sport_league_cup_definitions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "coverage" "PrismaCupCoverage" NOT NULL,
    "name_kind" "PrismaCupName" NOT NULL,
    "proper_name" VARCHAR(100),
    "description" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_cup_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_cup_definition_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "cup_definition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_cup_definition_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_cup_definition_contest_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_definition_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_cup_definition_contest_types_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definitions_sport_league_id_key_key" ON "sport_league_cup_definitions"("sport_league_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definitions_sport_league_id_id_key" ON "sport_league_cup_definitions"("sport_league_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_cup_definition_slots_sport_league_id_cup_defin_idx" ON "sport_league_cup_definition_slots"("sport_league_id", "cup_definition_id");

-- CreateIndex
CREATE INDEX "sport_league_cup_definition_slots_sport_league_id_sport_lea_idx" ON "sport_league_cup_definition_slots"("sport_league_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definition_slots_cup_definition_id_sport_l_key" ON "sport_league_cup_definition_slots"("cup_definition_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_cup_definition_contest_types_cup_definition_id_key" ON "sport_league_cup_definition_contest_types"("cup_definition_id", "contest_type");

-- AddForeignKey
ALTER TABLE "sport_league_cup_definitions" ADD CONSTRAINT "sport_league_cup_definitions_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definition_slots" ADD CONSTRAINT "sport_league_cup_definition_slots_definition_fkey" FOREIGN KEY ("sport_league_id", "cup_definition_id") REFERENCES "sport_league_cup_definitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definition_slots" ADD CONSTRAINT "sport_league_cup_definition_slots_slot_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_cup_definition_contest_types" ADD CONSTRAINT "sport_league_cup_definition_contest_types_cup_definition_i_fkey" FOREIGN KEY ("cup_definition_id") REFERENCES "sport_league_cup_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A definition names its proper part exactly when it is a NAMED cup.
ALTER TABLE "sport_league_cup_definitions" ADD CONSTRAINT "sport_league_cup_definitions_proper_name_check"
    CHECK (("name_kind" = 'NAMED') = ("proper_name" IS NOT NULL));

-- Only a ONE_SLOT ranked setup counts in cups: tiered, budget and a single-round Clutch Card.
UPDATE "contest_config_templates" SET "counts_in_cups" = true
WHERE "coverage_mode" = 'ONE_SLOT' AND "contest_type" IN ('TIERED', 'BUDGET_PICK', 'CLUTCH_CARD');

-- A Season Cup wherever a single-slot setup can fill one: every sport league with a ONE_SLOT tiered or
-- budget template (golf, tennis and the races). Team sports get theirs with Clutch Cards (#2030).
INSERT INTO "sport_league_cup_definitions" ("sport_league_id", "key", "coverage", "name_kind", "description")
SELECT l."id", 'SEASON', 'ALL_SLOTS', 'SEASON',
    'The season-long race in this sport league: every single-event tiered or budget contest of the Season adds its squads'' points, so a league that plays the sport all year has a winner for it.'
FROM "sport_leagues" l
WHERE EXISTS (
    SELECT 1 FROM "contest_config_templates" t
    WHERE t."sport_league_id" = l."id" AND t."counts_in_cups" AND t."contest_type" IN ('TIERED', 'BUDGET_PICK')
);

-- Golf's Majors Cup and tennis's Grand Slam cup cover only those events.
INSERT INTO "sport_league_cup_definitions" ("sport_league_id", "key", "coverage", "name_kind", "description")
SELECT l."id", 'MAJORS', 'LISTED_SLOTS'::"PrismaCupCoverage", 'MAJORS'::"PrismaCupName",
    'The majors only: the tiered and budget contests on the tour''s major championships add up to a cup of their own, beside the Season Cup.'
FROM "sport_leagues" l WHERE l."url_segment" IN ('pga', 'lpga')
UNION ALL
SELECT l."id", 'GRAND_SLAM', 'LISTED_SLOTS'::"PrismaCupCoverage", 'GRAND_SLAM'::"PrismaCupName",
    'The four Grand Slams only: the tiered and budget contests on the Australian Open, Roland Garros, Wimbledon and the US Open add up to a cup of their own, beside the Season Cup.'
FROM "sport_leagues" l WHERE l."url_segment" IN ('atp', 'wta');

INSERT INTO "sport_league_cup_definition_slots" ("sport_league_id", "cup_definition_id", "sport_league_competition_slot_id")
SELECT d."sport_league_id", d."id", s."id"
FROM "sport_league_cup_definitions" d
JOIN "sport_leagues" l ON l."id" = d."sport_league_id"
JOIN "sport_league_competition_slots" s ON s."sport_league_id" = d."sport_league_id"
WHERE (d."key" = 'MAJORS' AND l."url_segment" = 'pga' AND s."key" IN ('MASTERS', 'PGA_CHAMPIONSHIP', 'US_OPEN', 'OPEN_CHAMPIONSHIP'))
   OR (d."key" = 'MAJORS' AND l."url_segment" = 'lpga' AND s."key" IN ('CHEVRON_CHAMPIONSHIP', 'KPMG_WOMENS_PGA_CHAMPIONSHIP', 'US_WOMENS_OPEN', 'AMUNDI_EVIAN_CHAMPIONSHIP', 'AIG_WOMENS_OPEN'))
   OR (d."key" = 'GRAND_SLAM' AND s."key" IN ('AUSTRALIAN_OPEN', 'ROLAND_GARROS', 'WIMBLEDON', 'US_OPEN'));

-- Every seeded cup counts tiered and budget contests.
INSERT INTO "sport_league_cup_definition_contest_types" ("cup_definition_id", "contest_type")
SELECT d."id", t."contest_type"::"PrismaContestType"
FROM "sport_league_cup_definitions" d, (VALUES ('TIERED'), ('BUDGET_PICK')) AS t("contest_type");

-- Each cup is its sport league's Season Cup. A cup with none (an NFL pick'em cup, say) goes with its
-- standings, each listed first.
ALTER TABLE "cups" ADD COLUMN "cup_definition_id" UUID;

UPDATE "cups" c SET "cup_definition_id" = d."id"
FROM "sport_league_cup_definitions" d
WHERE d."sport_league_id" = c."sport_league_id" AND d."key" = 'SEASON';

DO $$
DECLARE
    gone RECORD;
BEGIN
    FOR gone IN SELECT c."id", c."league_id", c."sport_league_id", c."status" FROM "cups" c WHERE c."cup_definition_id" IS NULL LOOP
        RAISE NOTICE 'Deleting cup % (league %, sport league %, %): no cup definition holds it', gone."id", gone."league_id", gone."sport_league_id", gone."status";
    END LOOP;
END $$;

DELETE FROM "cups" WHERE "cup_definition_id" IS NULL;

ALTER TABLE "cups" ALTER COLUMN "cup_definition_id" SET NOT NULL;

DROP INDEX "cups_league_id_sport_league_season_id_key";

-- CreateIndex
CREATE INDEX "cups_sport_league_id_cup_definition_id_idx" ON "cups"("sport_league_id", "cup_definition_id");

-- CreateIndex
CREATE INDEX "cups_sport_league_season_id_status_idx" ON "cups"("sport_league_season_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cups_league_id_sport_league_season_id_cup_definition_id_key" ON "cups"("league_id", "sport_league_season_id", "cup_definition_id");

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_definition_fkey" FOREIGN KEY ("sport_league_id", "cup_definition_id") REFERENCES "sport_league_cup_definitions"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A finding about a cup names it by a typed column (#2036), scoped to the finding's sport league
-- like its slot and participant, and the column joins the subject: two cups are two findings.
CREATE UNIQUE INDEX "cups_sport_league_id_id_key" ON "cups"("sport_league_id", "id");
-- The sport league's own index is now the leading column of the definition and finding keys.
DROP INDEX "cups_sport_league_id_idx";
ALTER TABLE "provider_sync_findings" ADD COLUMN "cup_id" UUID;
ALTER TABLE "provider_sync_findings"
  ADD CONSTRAINT "provider_sync_findings_cup_id_fkey"
  FOREIGN KEY ("sport_league_id", "cup_id") REFERENCES "cups"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "provider_sync_findings_cup_id_idx" ON "provider_sync_findings"("cup_id");
DROP INDEX "provider_sync_findings_subject_key";
CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "provider_season_type", "provider_place", "sync_kind", "participant_id", "season_slot_id", "cup_id") NULLS NOT DISTINCT;
