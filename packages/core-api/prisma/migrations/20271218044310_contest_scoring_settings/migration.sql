-- 18b.2a (#2018): a contest's scoring settings move out of JSON into typed rows on its
-- ContestScoringConfiguration. The configuration gains its scoring definition, and each definition
-- with settings has its own table, held to that definition by a scoped key (configuration id and
-- definition):
--   * STROKES_TO_PAR_TOTAL (renamed from GOLF_RELATIVE_TO_PAR_TOTAL): what an unplayed round scores.
--   * FINISH_POSITION_POINTS: the "did not finish" value, and one row per scoring place (the
--     positional points table becomes place rows: index 0 is place 1).
--   * KNOCKOUT_ROUND_POINTS: pointsPerWin, roundMultiplier and upsetBonusPerSeed. Today's round
--     values are a geometric series on every seeded row (1, 2, 4, ... or 1, 1, 1, ...), so
--     pointsPerWin is the first value and roundMultiplier the ratio. A row that is not a series
--     stops the migration with its list: no conversion is guessed. SEED_DIFFERENCE times m becomes
--     upsetBonusPerSeed m; NONE becomes 0.
--   * CORRECT_PICK (pick'em and survivor) and SQUARES_PERIOD_WIN take no settings yet (18b.2b adds
--     pick'em's). Their contests' placeholder knockout rule ([1], no bonus) is dropped.
-- A template's settings come from its config_json's "scoring" key, a contest's from its first
-- active participant scoring rule; both sources are then retired: the key is removed and the rule
-- table dropped.

-- CreateEnum
CREATE TYPE "PrismaScoringDefinition" AS ENUM ('STROKES_TO_PAR_TOTAL', 'FINISH_POSITION_POINTS', 'KNOCKOUT_ROUND_POINTS', 'CORRECT_PICK', 'SQUARES_PERIOD_WIN');

ALTER TABLE "contest_scoring_configurations" ADD COLUMN "scoring_definition" "PrismaScoringDefinition";

-- CreateTable
CREATE TABLE "contest_scoring_strokes_to_par" (
    "configuration_id" UUID NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "unplayed_round_to_par" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_strokes_to_par_pkey" PRIMARY KEY ("configuration_id"),
    CONSTRAINT "contest_scoring_strokes_to_par_definition_check" CHECK ("scoring_definition" = 'STROKES_TO_PAR_TOTAL'),
    CONSTRAINT "contest_scoring_strokes_to_par_range_check" CHECK ("unplayed_round_to_par" BETWEEN 0 AND 20)
);

-- CreateTable
CREATE TABLE "contest_scoring_finish_points" (
    "configuration_id" UUID NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "did_not_finish_points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_finish_points_pkey" PRIMARY KEY ("configuration_id"),
    CONSTRAINT "contest_scoring_finish_points_definition_check" CHECK ("scoring_definition" = 'FINISH_POSITION_POINTS'),
    CONSTRAINT "contest_scoring_finish_points_range_check" CHECK ("did_not_finish_points" >= 0)
);

-- CreateTable
CREATE TABLE "contest_scoring_finish_place_points" (
    "configuration_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_finish_place_points_pkey" PRIMARY KEY ("configuration_id","place"),
    CONSTRAINT "contest_scoring_finish_place_points_range_check" CHECK ("place" >= 1 AND "points" >= 0)
);

-- CreateTable
CREATE TABLE "contest_scoring_game_points" (
    "configuration_id" UUID NOT NULL,
    "scoring_definition" "PrismaScoringDefinition" NOT NULL,
    "points_per_win" INTEGER NOT NULL,
    "round_multiplier" INTEGER NOT NULL,
    "upset_bonus_per_seed" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_scoring_game_points_pkey" PRIMARY KEY ("configuration_id"),
    CONSTRAINT "contest_scoring_game_points_definition_check" CHECK ("scoring_definition" = 'KNOCKOUT_ROUND_POINTS'),
    CONSTRAINT "contest_scoring_game_points_range_check" CHECK ("points_per_win" >= 1 AND "round_multiplier" >= 1 AND "upset_bonus_per_seed" >= 0)
);

-- Each configuration's source: a template's contest type and "scoring" key, or a contest's contest
-- type and first active rule.
CREATE TEMPORARY TABLE "scoring_sources" AS
SELECT t."scoring_configuration_id" AS configuration_id,
       'template ' || t."id" AS owner,
       t."contest_type"::text AS contest_type,
       t."config_json"->'scoring'->>'participantScoringDefinitionId' AS definition,
       t."config_json"->'scoring'->'config' AS config
FROM "contest_config_templates" t
UNION ALL
SELECT c."scoring_configuration_id",
       'contest configuration ' || c."id",
       contest."contest_type"::text,
       rule."participant_scoring_definition_id",
       rule."config"
FROM "contest_configurations" c
JOIN "contests" contest ON contest."id" = c."contest_id"
LEFT JOIN LATERAL (
    SELECT r."participant_scoring_definition_id", r."config"
    FROM "participant_contest_scoring_rules" r
    WHERE r."contest_configuration_id" = c."id" AND r."active"
    ORDER BY r."sort_order"
    LIMIT 1
) rule ON TRUE;

-- Pick'em and survivor score correct picks and squares a box's period win, whatever placeholder
-- rule they carried; every other contest type scores by its definition.
ALTER TABLE "scoring_sources" ADD COLUMN scoring_definition "PrismaScoringDefinition";
UPDATE "scoring_sources" SET scoring_definition = CASE
    WHEN contest_type IN ('PICK_EM', 'SURVIVOR') THEN 'CORRECT_PICK'::"PrismaScoringDefinition"
    WHEN contest_type = 'SQUARES' THEN 'SQUARES_PERIOD_WIN'::"PrismaScoringDefinition"
    WHEN definition = 'GOLF_RELATIVE_TO_PAR_TOTAL' THEN 'STROKES_TO_PAR_TOTAL'::"PrismaScoringDefinition"
    WHEN definition = 'FINISH_POSITION_POINTS' THEN 'FINISH_POSITION_POINTS'::"PrismaScoringDefinition"
    WHEN definition = 'KNOCKOUT_ROUND_POINTS' THEN 'KNOCKOUT_ROUND_POINTS'::"PrismaScoringDefinition"
END;

-- A knockout row's round values as a series: its first value and the ratio of the second to it.
ALTER TABLE "scoring_sources" ADD COLUMN points_per_win INTEGER, ADD COLUMN round_multiplier INTEGER;
UPDATE "scoring_sources" SET
    points_per_win = (config->'roundValues'->>0)::int,
    round_multiplier = CASE
        WHEN jsonb_array_length(config->'roundValues') = 1 THEN 1
        WHEN (config->'roundValues'->>0)::int > 0 THEN (config->'roundValues'->>1)::int / (config->'roundValues'->>0)::int
    END
WHERE scoring_definition = 'KNOCKOUT_ROUND_POINTS' AND jsonb_typeof(config->'roundValues') = 'array' AND jsonb_array_length(config->'roundValues') >= 1;

-- Stop on any row these rules cannot carry across, listing every one.
DO $$
DECLARE
    problems TEXT;
BEGIN
    SELECT string_agg(owner || ': ' || reason, E'\n' ORDER BY owner) INTO problems
    FROM (
        SELECT owner, 'no scoring definition (' || coalesce(definition, 'none') || ')' AS reason
        FROM "scoring_sources" WHERE scoring_definition IS NULL
        UNION ALL
        SELECT owner, 'unplayed round to par missing or outside 0 to 20'
        FROM "scoring_sources"
        WHERE scoring_definition = 'STROKES_TO_PAR_TOTAL'
          AND NOT coalesce((config->>'unplayedRoundToPar')::int BETWEEN 0 AND 20, FALSE)
        UNION ALL
        SELECT owner, 'finish points table or did-not-finish value missing'
        FROM "scoring_sources"
        WHERE scoring_definition = 'FINISH_POSITION_POINTS'
          AND (jsonb_typeof(config->'pointsTable') IS DISTINCT FROM 'array' OR jsonb_array_length(config->'pointsTable') = 0
            OR coalesce((config->>'didNotFinishPoints')::int, -1) < 0
            OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(config->'pointsTable') p WHERE p::int < 0))
        UNION ALL
        SELECT owner, 'finish points table ' || (config->>'pointsTable') || ' scores a worse place more than a better one, or holds more than 50 places or a value over 1000'
        FROM "scoring_sources" s
        WHERE scoring_definition = 'FINISH_POSITION_POINTS' AND jsonb_typeof(config->'pointsTable') = 'array'
          AND (jsonb_array_length(config->'pointsTable') > 50
            OR coalesce((config->>'didNotFinishPoints')::int, 0) > 1000
            OR EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(s.config->'pointsTable') WITH ORDINALITY p(value, n)
                WHERE p.value::int > 1000
                   OR (p.n > 1 AND p.value::int > (s.config->'pointsTable'->>(p.n::int - 2))::int)))
        UNION ALL
        SELECT owner, 'round values ' || coalesce(config->>'roundValues', 'missing') || ' are not a series a first value and a whole-number ratio give'
        FROM "scoring_sources" s
        WHERE scoring_definition = 'KNOCKOUT_ROUND_POINTS'
          AND (points_per_win IS NULL OR points_per_win < 1 OR points_per_win > 1000 OR round_multiplier IS NULL OR round_multiplier < 1 OR round_multiplier > 4
            OR EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(s.config->'roundValues') WITH ORDINALITY v(value, n)
                WHERE v.value::numeric <> s.points_per_win * power(s.round_multiplier::numeric, (v.n - 1)::numeric)))
        UNION ALL
        SELECT owner, 'upset bonus ' || coalesce(config->>'upsetBonus', 'missing') || ' is neither NONE nor SEED_DIFFERENCE with a multiplier of at least 1'
        FROM "scoring_sources"
        WHERE scoring_definition = 'KNOCKOUT_ROUND_POINTS'
          AND NOT (config->'upsetBonus'->>'rule' = 'NONE'
            OR (config->'upsetBonus'->>'rule' = 'SEED_DIFFERENCE' AND coalesce((config->'upsetBonus'->>'multiplier')::int, 0) >= 1))
    ) found;
    IF problems IS NOT NULL THEN
        RAISE EXCEPTION E'18b.2a: these scoring rows cannot move into typed settings:\n%', problems;
    END IF;
END $$;

-- A configuration no template or contest points at scores nothing (none should exist: deleting a
-- contest deletes its configuration); it is removed rather than given a guessed definition.
DELETE FROM "contest_scoring_configurations" c
WHERE NOT EXISTS (SELECT 1 FROM "contest_config_templates" t WHERE t."scoring_configuration_id" = c."id")
  AND NOT EXISTS (SELECT 1 FROM "contest_configurations" cc WHERE cc."scoring_configuration_id" = c."id");

UPDATE "contest_scoring_configurations" c
SET "scoring_definition" = s.scoring_definition
FROM "scoring_sources" s
WHERE s.configuration_id = c."id";

ALTER TABLE "contest_scoring_configurations" ALTER COLUMN "scoring_definition" SET NOT NULL;

INSERT INTO "contest_scoring_strokes_to_par" ("configuration_id", "scoring_definition", "unplayed_round_to_par", "updated_at")
SELECT configuration_id, scoring_definition, (config->>'unplayedRoundToPar')::int, CURRENT_TIMESTAMP
FROM "scoring_sources" WHERE scoring_definition = 'STROKES_TO_PAR_TOTAL';

INSERT INTO "contest_scoring_finish_points" ("configuration_id", "scoring_definition", "did_not_finish_points", "updated_at")
SELECT configuration_id, scoring_definition, (config->>'didNotFinishPoints')::int, CURRENT_TIMESTAMP
FROM "scoring_sources" WHERE scoring_definition = 'FINISH_POSITION_POINTS';

INSERT INTO "contest_scoring_finish_place_points" ("configuration_id", "place", "points", "updated_at")
SELECT s.configuration_id, p.n::int, p.value::int, CURRENT_TIMESTAMP
FROM "scoring_sources" s
CROSS JOIN LATERAL jsonb_array_elements_text(s.config->'pointsTable') WITH ORDINALITY p(value, n)
WHERE s.scoring_definition = 'FINISH_POSITION_POINTS';

INSERT INTO "contest_scoring_game_points" ("configuration_id", "scoring_definition", "points_per_win", "round_multiplier", "upset_bonus_per_seed", "updated_at")
SELECT configuration_id, scoring_definition, points_per_win, round_multiplier,
       CASE WHEN config->'upsetBonus'->>'rule' = 'SEED_DIFFERENCE' THEN (config->'upsetBonus'->>'multiplier')::int ELSE 0 END,
       CURRENT_TIMESTAMP
FROM "scoring_sources" WHERE scoring_definition = 'KNOCKOUT_ROUND_POINTS';

-- The JSON sources are retired.
UPDATE "contest_config_templates" SET "config_json" = "config_json" - 'scoring' WHERE "config_json" ? 'scoring';
UPDATE "contest_configurations" SET "config_json" = "config_json" - 'scoring' WHERE "config_json" ? 'scoring';

-- DropTable
DROP TABLE "participant_contest_scoring_rules";
DROP TABLE "scoring_sources";

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_strokes_to_par_configuration_id_scoring_def_key" ON "contest_scoring_strokes_to_par"("configuration_id", "scoring_definition");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_finish_points_configuration_id_scoring_defi_key" ON "contest_scoring_finish_points"("configuration_id", "scoring_definition");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_game_points_configuration_id_scoring_defini_key" ON "contest_scoring_game_points"("configuration_id", "scoring_definition");

-- CreateIndex
CREATE UNIQUE INDEX "contest_scoring_configurations_id_definition_key" ON "contest_scoring_configurations"("id", "scoring_definition");

-- AddForeignKey
ALTER TABLE "contest_scoring_strokes_to_par" ADD CONSTRAINT "contest_scoring_strokes_to_par_configuration_id_scoring_de_fkey" FOREIGN KEY ("configuration_id", "scoring_definition") REFERENCES "contest_scoring_configurations"("id", "scoring_definition") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_finish_points" ADD CONSTRAINT "contest_scoring_finish_points_configuration_id_scoring_def_fkey" FOREIGN KEY ("configuration_id", "scoring_definition") REFERENCES "contest_scoring_configurations"("id", "scoring_definition") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_finish_place_points" ADD CONSTRAINT "contest_scoring_finish_place_points_configuration_id_fkey" FOREIGN KEY ("configuration_id") REFERENCES "contest_scoring_finish_points"("configuration_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT "contest_scoring_game_points_configuration_id_scoring_defin_fkey" FOREIGN KEY ("configuration_id", "scoring_definition") REFERENCES "contest_scoring_configurations"("id", "scoring_definition") ON DELETE CASCADE ON UPDATE CASCADE;
