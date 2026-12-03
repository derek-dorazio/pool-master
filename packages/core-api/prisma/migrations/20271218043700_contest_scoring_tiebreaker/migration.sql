-- 18b.1 (#2018, #368): a contest's scoring moves into a typed ContestScoringConfiguration, owned by
-- one template or one contest, and its first child is the tiebreaker: what an entry guesses and the
-- range it may guess in. Every template gets its own configuration row and every contest its own
-- copy. The tiebreaker rows are seeded on templates and copied to their contests, by the template's
-- contest type and its league's scoring family (never by name), with today's values:
--   * GAME_TOTAL_POINTS, 0 to 999: every PICK_EM and BRACKET template, whose entries already guess
--     the tiebreaker game's total points (source: the API's GAME_PICKS_TIEBREAKER_MAX, 0 to 999).
--   * WINNING_SCORE_TO_PAR, -40 to 10: every other template in a STROKE_PLAY league, whose entries
--     already guess the winning score against par (source: the web's guess list, +10 down to -30,
--     with the floor widened to -40 to take the PGA TOUR record, -34 at the 2022 Sentry).
-- Survivor, squares and every other league's roster templates have no tiebreaker, as today.

-- CreateEnum
CREATE TYPE "PrismaTiebreakerKind" AS ENUM ('WINNING_SCORE_TO_PAR', 'GAME_TOTAL_POINTS');

-- CreateTable
CREATE TABLE "contest_scoring_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contest_scoring_tiebreakers" (
    "configuration_id" UUID NOT NULL,
    "kind" "PrismaTiebreakerKind" NOT NULL,
    "min" INTEGER NOT NULL,
    "max" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_tiebreakers_pkey" PRIMARY KEY ("configuration_id"),
    CONSTRAINT "contest_scoring_tiebreakers_range_check" CHECK ("min" <= "max")
);

-- Each template and each contest configuration gets its own configuration row.
ALTER TABLE "contest_config_templates" ADD COLUMN "scoring_configuration_id" UUID;
ALTER TABLE "contest_configurations" ADD COLUMN "scoring_configuration_id" UUID;

UPDATE "contest_config_templates" SET "scoring_configuration_id" = gen_random_uuid();
UPDATE "contest_configurations" SET "scoring_configuration_id" = gen_random_uuid();

INSERT INTO "contest_scoring_configurations" ("id", "updated_at")
SELECT "scoring_configuration_id", CURRENT_TIMESTAMP FROM "contest_config_templates"
UNION ALL
SELECT "scoring_configuration_id", CURRENT_TIMESTAMP FROM "contest_configurations";

ALTER TABLE "contest_config_templates" ALTER COLUMN "scoring_configuration_id" SET NOT NULL;
ALTER TABLE "contest_configurations" ALTER COLUMN "scoring_configuration_id" SET NOT NULL;

-- The templates' tiebreakers.
INSERT INTO "contest_scoring_tiebreakers" ("configuration_id", "kind", "min", "max", "updated_at")
SELECT t."scoring_configuration_id", 'GAME_TOTAL_POINTS', 0, 999, CURRENT_TIMESTAMP
FROM "contest_config_templates" t
WHERE t."contest_type" IN ('PICK_EM', 'BRACKET');

INSERT INTO "contest_scoring_tiebreakers" ("configuration_id", "kind", "min", "max", "updated_at")
SELECT t."scoring_configuration_id", 'WINNING_SCORE_TO_PAR', -40, 10, CURRENT_TIMESTAMP
FROM "contest_config_templates" t
JOIN "sport_leagues" l ON l."id" = t."sport_league_id"
WHERE l."scoring_family" = 'STROKE_PLAY' AND t."contest_type" NOT IN ('PICK_EM', 'BRACKET');

-- Each contest copies its template's tiebreaker.
INSERT INTO "contest_scoring_tiebreakers" ("configuration_id", "kind", "min", "max", "updated_at")
SELECT c."scoring_configuration_id", tb."kind", tb."min", tb."max", CURRENT_TIMESTAMP
FROM "contest_configurations" c
JOIN "contest_config_templates" t ON t."id" = c."template_id"
JOIN "contest_scoring_tiebreakers" tb ON tb."configuration_id" = t."scoring_configuration_id";

-- CreateIndex
CREATE UNIQUE INDEX "contest_configurations_scoring_configuration_id_key" ON "contest_configurations"("scoring_configuration_id");

-- CreateIndex
CREATE UNIQUE INDEX "contest_config_templates_scoring_configuration_id_key" ON "contest_config_templates"("scoring_configuration_id");

-- AddForeignKey
ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_scoring_configuration_id_fkey" FOREIGN KEY ("scoring_configuration_id") REFERENCES "contest_scoring_configurations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_scoring_configuration_id_fkey" FOREIGN KEY ("scoring_configuration_id") REFERENCES "contest_scoring_configurations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_tiebreakers" ADD CONSTRAINT "contest_scoring_tiebreakers_configuration_id_fkey" FOREIGN KEY ("configuration_id") REFERENCES "contest_scoring_configurations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
