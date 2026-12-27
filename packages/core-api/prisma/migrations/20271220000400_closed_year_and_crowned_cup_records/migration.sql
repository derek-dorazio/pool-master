-- #3971 step 1 (#3972): the closed championship year's and the crowned cup's own records, so
-- History, trophies, cups and records never read in-season rows for a year that is over. The year
-- close writes the year's contests, their recurring-contest key and each squad's finish and
-- points; the crowning writes the cup's contests and each squad's points in each. No backfill:
-- a year closed or a cup crowned before this migration keeps only its standings.

-- CreateEnum
CREATE TYPE "PrismaContestResultCount" AS ENUM ('COUNTED', 'NOT_COUNTED', 'NO_RESULT', 'NOT_IN_CHAMPIONSHIP');

-- CreateEnum
CREATE TYPE "PrismaClosedYearFinishOutcome" AS ENUM ('PLACED', 'ENTERED_NOT_PLACED');

-- AlterTable
-- Rows written before this migration get empty tallies (no backfill); the defaults then go, so
-- the close must write both.
ALTER TABLE "league_championship_year_standings" ADD COLUMN     "place_counts" INTEGER[] DEFAULT ARRAY[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]::INTEGER[],
ADD COLUMN     "played" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "league_championship_year_standings" ALTER COLUMN "place_counts" DROP DEFAULT,
ALTER COLUMN "played" DROP DEFAULT;

-- CreateTable
CREATE TABLE "cup_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_id" UUID NOT NULL,
    "contest_id" UUID,
    "contest_name" VARCHAR(200) NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "first_event_starts_at" TIMESTAMPTZ NOT NULL,
    "ended_at" TIMESTAMPTZ,
    "ranked_entry_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cup_contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cup_standing_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cup_id" UUID NOT NULL,
    "cup_standing_id" UUID NOT NULL,
    "cup_contest_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "tied_count" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cup_standing_contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_contests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_id" UUID NOT NULL,
    "contest_id" UUID,
    "contest_name" VARCHAR(200) NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "setup_name" VARCHAR(200),
    "trophy_template_id" UUID,
    "sport_league_id" UUID NOT NULL,
    "sport_league_name" VARCHAR(200) NOT NULL,
    "sport_league_season_id" UUID NOT NULL,
    "season_name" VARCHAR(100) NOT NULL,
    "previous_season_id" UUID,
    "event_name" VARCHAR(200),
    "event_week_number" INTEGER,
    "sole_slot_name" VARCHAR(200),
    "ended_at" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "entry_count" INTEGER NOT NULL,
    "ranked_entry_count" INTEGER NOT NULL,
    "championship_count" "PrismaContestResultCount" NOT NULL,
    "counted_in_cup" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_contests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_contest_trophy_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_contest_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_contest_trophy_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_championship_year_contest_finishes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_championship_year_contest_id" UUID NOT NULL,
    "squad_id" UUID NOT NULL,
    "outcome" "PrismaClosedYearFinishOutcome" NOT NULL,
    "place" INTEGER,
    "tied_count" INTEGER,
    "points" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_championship_year_contest_finishes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cup_contests_contest_id_idx" ON "cup_contests"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_contests_cup_id_contest_id_key" ON "cup_contests"("cup_id", "contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_contests_id_cup_id_key" ON "cup_contests"("id", "cup_id");

-- CreateIndex
CREATE INDEX "cup_standing_contests_cup_contest_id_cup_id_idx" ON "cup_standing_contests"("cup_contest_id", "cup_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_standing_contests_cup_standing_id_cup_contest_id_key" ON "cup_standing_contests"("cup_standing_id", "cup_contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_contests_contest_id_key" ON "league_championship_year_contests"("contest_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_league_championship_year__idx" ON "league_championship_year_contests"("league_championship_year_id", "settled_at");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_trophy_template_id_idx" ON "league_championship_year_contests"("trophy_template_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_sport_league_id_sport_lea_idx" ON "league_championship_year_contests"("sport_league_id", "sport_league_season_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contests_sport_league_id_previous__idx" ON "league_championship_year_contests"("sport_league_id", "previous_season_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contest_trophy_slots_sport_league__idx" ON "league_championship_year_contest_trophy_slots"("sport_league_competition_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_contest_trophy_slots_league_champi_key" ON "league_championship_year_contest_trophy_slots"("league_championship_year_contest_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE INDEX "league_championship_year_contest_finishes_squad_id_idx" ON "league_championship_year_contest_finishes"("squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_championship_year_contest_finishes_league_championsh_key" ON "league_championship_year_contest_finishes"("league_championship_year_contest_id", "squad_id");

-- CreateIndex
CREATE UNIQUE INDEX "cup_standings_id_cup_id_key" ON "cup_standings"("id", "cup_id");

-- AddForeignKey
ALTER TABLE "cup_contests" ADD CONSTRAINT "cup_contests_cup_id_fkey" FOREIGN KEY ("cup_id") REFERENCES "cups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_contests" ADD CONSTRAINT "cup_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_standing_contests" ADD CONSTRAINT "cup_standing_contests_standing_fkey" FOREIGN KEY ("cup_standing_id", "cup_id") REFERENCES "cup_standings"("id", "cup_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cup_standing_contests" ADD CONSTRAINT "cup_standing_contests_contest_fkey" FOREIGN KEY ("cup_contest_id", "cup_id") REFERENCES "cup_contests"("id", "cup_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_league_championship_year_fkey" FOREIGN KEY ("league_championship_year_id") REFERENCES "league_championship_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_trophy_template_id_fkey" FOREIGN KEY ("trophy_template_id") REFERENCES "contest_config_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_season_fkey" FOREIGN KEY ("sport_league_id", "sport_league_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_previous_season_fkey" FOREIGN KEY ("sport_league_id", "previous_season_id") REFERENCES "sport_league_seasons"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_trophy_slots" ADD CONSTRAINT "league_championship_year_contest_trophy_slots_league_champ_fkey" FOREIGN KEY ("league_championship_year_contest_id") REFERENCES "league_championship_year_contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_trophy_slots" ADD CONSTRAINT "league_championship_year_contest_trophy_slots_sport_league_fkey" FOREIGN KEY ("sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_finishes" ADD CONSTRAINT "league_championship_year_contest_finishes_league_champions_fkey" FOREIGN KEY ("league_championship_year_contest_id") REFERENCES "league_championship_year_contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_year_contest_finishes" ADD CONSTRAINT "league_championship_year_contest_finishes_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Ten counts, 1st to 10th.
ALTER TABLE league_championship_year_standings ADD CONSTRAINT league_championship_year_standings_place_counts_check CHECK (place_counts IS NOT NULL AND cardinality(place_counts) = 10);

-- A place, its tied count and its points are set together, exactly for a PLACED squad.
ALTER TABLE league_championship_year_contest_finishes ADD CONSTRAINT league_championship_year_contest_finishes_outcome_check CHECK ((outcome = 'PLACED'::"PrismaClosedYearFinishOutcome") = (place IS NOT NULL) AND (outcome = 'PLACED'::"PrismaClosedYearFinishOutcome") = (tied_count IS NOT NULL) AND (outcome = 'PLACED'::"PrismaClosedYearFinishOutcome") = (points IS NOT NULL));

-- An event is named by its stored name or by its week, never both.
ALTER TABLE league_championship_year_contests ADD CONSTRAINT league_championship_year_contests_event_name_check CHECK (event_name IS NULL OR event_week_number IS NULL);

-- The championship's name at the close (#3971). A year closed before this takes its league's name
-- as it reads now; from here on the close copies it.
ALTER TABLE "league_championship_years" ADD COLUMN "cup_name" TEXT;
UPDATE "league_championship_years" y SET "cup_name" = l."cup_name" FROM "leagues" l WHERE l."id" = y."league_id";
ALTER TABLE "league_championship_years" ALTER COLUMN "cup_name" SET NOT NULL;

-- The parts of a crowned cup's name, copied at its crowning (#3971). A cup crowned before this
-- takes them as they read now; from here on the crowning copies them.
ALTER TABLE "cups" ADD COLUMN "crowned_championship_year" INTEGER,
ADD COLUMN "crowned_sport_league_name" VARCHAR(200),
ADD COLUMN "crowned_name_kind" "PrismaCupName",
ADD COLUMN "crowned_proper_name" VARCHAR(100);
UPDATE "cups" c SET
  "crowned_championship_year" = s."championship_year",
  "crowned_sport_league_name" = sl."name",
  "crowned_name_kind" = d."name_kind",
  "crowned_proper_name" = d."proper_name"
FROM "sport_league_seasons" s, "sport_leagues" sl, "sport_league_cup_definitions" d
WHERE s."id" = c."sport_league_season_id" AND sl."id" = c."sport_league_id" AND d."id" = c."cup_definition_id" AND c."status" = 'CROWNED';
ALTER TABLE "cups" DROP CONSTRAINT "cups_crowned_check";
ALTER TABLE "cups" ADD CONSTRAINT "cups_crowned_check" CHECK (
  (("status" = 'CROWNED') = ("crowned_at" IS NOT NULL))
  AND (("status" = 'CROWNED') = ("crowned_points_profile_id" IS NOT NULL))
  AND (("status" = 'CROWNED') = ("crowned_championship_year" IS NOT NULL))
  AND (("status" = 'CROWNED') = ("crowned_sport_league_name" IS NOT NULL))
  AND (("status" = 'CROWNED') = ("crowned_name_kind" IS NOT NULL))
  AND ("status" = 'CROWNED' OR "crowned_proper_name" IS NULL)
);

-- A trophy is named from its setup, so a closed contest keyed to a trophy keeps the setup's name.
ALTER TABLE "league_championship_year_contests" ADD CONSTRAINT "league_championship_year_contests_trophy_setup_check" CHECK ("trophy_template_id" IS NULL OR "setup_name" IS NOT NULL);
