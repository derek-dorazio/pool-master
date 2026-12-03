-- 18b.2b (#2018): a pick'em's scoring settings move out of its rules JSON into a typed row. A
-- CORRECT_PICK configuration of a pick'em template or contest gets a game-points row: 1 point for
-- a correct pick (times its confidence in a confidence pool), and what a correct pick names, its
-- pick basis, carried from the rules' "againstTheSpread" flag (true is AGAINST_THE_SPREAD; a
-- template #2360 switched off keeps its basis, so its way back is to switch it on). The flag is
-- then removed from every rules JSON. A survivor's CORRECT_PICK takes no row: it scores survival,
-- not points.
--   * The game-points row is shared with KNOCKOUT_ROUND_POINTS, so its definition check widens
--     to the two. A knockout always picks straight up. A correct pick has no round multiplier (no
--     stored order numbers a pick'em's weeks, so it is pinned to 1) and no upset bonus (0).

-- CreateEnum
CREATE TYPE "PrismaGamePickBasis" AS ENUM ('STRAIGHT_UP', 'AGAINST_THE_SPREAD');

-- Every knockout row picks straight up; the default is only for this backfill.
ALTER TABLE "contest_scoring_game_points" ADD COLUMN "pick_basis" "PrismaGamePickBasis" NOT NULL DEFAULT 'STRAIGHT_UP';
ALTER TABLE "contest_scoring_game_points" ALTER COLUMN "pick_basis" DROP DEFAULT;

ALTER TABLE "contest_scoring_game_points" DROP CONSTRAINT "contest_scoring_game_points_definition_check";
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT "contest_scoring_game_points_definition_check"
    CHECK ("scoring_definition" IN ('KNOCKOUT_ROUND_POINTS', 'CORRECT_PICK'));
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT "contest_scoring_game_points_knockout_straight_up_check"
    CHECK ("scoring_definition" <> 'KNOCKOUT_ROUND_POINTS' OR "pick_basis" = 'STRAIGHT_UP');
ALTER TABLE "contest_scoring_game_points" ADD CONSTRAINT "contest_scoring_game_points_correct_pick_check"
    CHECK ("scoring_definition" <> 'CORRECT_PICK' OR ("round_multiplier" = 1 AND "upset_bonus_per_seed" = 0));

-- Each pick'em configuration and its rules' flag: a template's, or a contest's.
CREATE TEMPORARY TABLE "pick_em_sources" AS
SELECT t."scoring_configuration_id" AS configuration_id,
       'template ' || t."id" AS owner,
       t."config_json"->'againstTheSpread' AS against_the_spread
FROM "contest_config_templates" t
WHERE t."contest_type" = 'PICK_EM'
UNION ALL
SELECT c."scoring_configuration_id",
       'contest configuration ' || c."id",
       c."config_json"->'againstTheSpread'
FROM "contest_configurations" c
JOIN "contests" contest ON contest."id" = c."contest_id"
WHERE contest."contest_type" = 'PICK_EM';

-- Stop, with the list, on a pick'em whose configuration does not score correct picks or whose flag
-- is not a boolean: no basis is guessed.
DO $$
DECLARE
    problems TEXT;
BEGIN
    SELECT string_agg(owner || ': ' || reason, E'\n' ORDER BY owner) INTO problems
    FROM (
        SELECT s.owner, 'scores by ' || coalesce(sc."scoring_definition"::text, 'nothing') || ', not CORRECT_PICK' AS reason
        FROM "pick_em_sources" s
        LEFT JOIN "contest_scoring_configurations" sc ON sc."id" = s.configuration_id
        WHERE sc."scoring_definition" IS DISTINCT FROM 'CORRECT_PICK'
        UNION ALL
        SELECT owner, 'againstTheSpread ' || coalesce(against_the_spread::text, 'missing') || ' is not true or false'
        FROM "pick_em_sources"
        WHERE jsonb_typeof(against_the_spread) IS DISTINCT FROM 'boolean'
    ) found;
    IF problems IS NOT NULL THEN
        RAISE EXCEPTION E'18b.2b: these pick''em rows cannot move into typed settings:\n%', problems;
    END IF;
END $$;

INSERT INTO "contest_scoring_game_points" ("configuration_id", "scoring_definition", "points_per_win", "round_multiplier", "upset_bonus_per_seed", "pick_basis", "updated_at")
SELECT configuration_id, 'CORRECT_PICK', 1, 1, 0,
       CASE WHEN (against_the_spread)::boolean THEN 'AGAINST_THE_SPREAD'::"PrismaGamePickBasis" ELSE 'STRAIGHT_UP'::"PrismaGamePickBasis" END,
       CURRENT_TIMESTAMP
FROM "pick_em_sources";

UPDATE "contest_config_templates" SET "config_json" = "config_json" - 'againstTheSpread' WHERE "config_json" ? 'againstTheSpread';
UPDATE "contest_configurations" SET "config_json" = "config_json" - 'againstTheSpread' WHERE "config_json" ? 'againstTheSpread';

DROP TABLE "pick_em_sources";
