-- #2120: a template's and a contest's rules move out of config_json into typed tables. A parent
-- rules row per owner (its contest type) and one child row per settings shape, held to its contest
-- types by a scoped key and a check; a bracket has no child. A template's entries-per-team limit
-- becomes its own column. Every guard runs before any DDL, so a row the move cannot carry stops the
-- migration with nothing changed.

-- 1. Guards -----------------------------------------------------------------------------------

DO $$
DECLARE
  -- The keys a rules document may hold: the live ones, and the stale ones zod stripped on read
  -- (startsAtRound and tiersUsed, retired by #2172; againstTheSpread and the embedded scoring, moved
  -- to the scoring row by #2018; selectionType).
  known_keys CONSTANT TEXT[] := ARRAY[
    'contestType', 'picksPerTier', 'countedScores', 'rosterSize', 'picksPerEntry', 'mode', 'lives',
    'reuseTeamsOnceAllUsed', 'maxSquaresPerEntry', 'maxEntriesPerSquad',
    'startsAtRound', 'tiersUsed', 'againstTheSpread', 'selectionType', 'scoring'
  ];
  bad TEXT;
BEGIN
  -- Every contest configuration has rules: a null one is looked at, never invented.
  SELECT string_agg(id::text, ', ') INTO bad FROM contest_configurations WHERE config_json IS NULL;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '#2120: contest configurations with no rules: %', bad;
  END IF;

  -- One view of every owner's rules, with the owner's contest type.
  CREATE TEMP TABLE rules_2120 ON COMMIT DROP AS
    SELECT 'template' AS owner, t.id, t.contest_type::text AS owner_type, t.config_json AS doc, t.scoring_configuration_id
    FROM contest_config_templates t
    UNION ALL
    SELECT 'contest', c.id, k.contest_type::text, c.config_json, c.scoring_configuration_id
    FROM contest_configurations c JOIN contests k ON k.id = c.contest_id;

  SELECT string_agg(owner || ' ' || id || ': ' || key, ', ') INTO bad
  FROM rules_2120, jsonb_object_keys(doc) AS key
  WHERE key <> ALL (known_keys);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '#2120: rules with unknown keys: %', bad;
  END IF;

  SELECT string_agg(owner || ' ' || id, ', ') INTO bad FROM rules_2120
  WHERE doc->>'contestType' IS DISTINCT FROM owner_type;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '#2120: rules whose contest type is not their owner''s: %', bad;
  END IF;

  -- Each type's own settings are present and in range; the survivor's two may be absent (defaults).
  SELECT string_agg(owner || ' ' || id, ', ') INTO bad FROM rules_2120 WHERE NOT CASE owner_type
    WHEN 'TIERED' THEN (doc->>'picksPerTier')::int >= 1 AND (doc->>'countedScores')::int >= 1
    WHEN 'CLUTCH_CARD' THEN (doc->>'picksPerTier')::int >= 1 AND (doc->>'countedScores')::int >= 1
    WHEN 'BUDGET_PICK' THEN (doc->>'rosterSize')::int BETWEEN 1 AND 12 AND (doc->>'countedScores')::int >= 1
    WHEN 'RANDOM_DRAW' THEN (doc->>'picksPerEntry')::int BETWEEN 1 AND 12 AND (doc->>'countedScores')::int >= 1
    WHEN 'PICK_EM' THEN doc->>'mode' IN ('STRAIGHT_UP', 'CONFIDENCE')
    WHEN 'SURVIVOR' THEN COALESCE((doc->>'lives')::int, 1) BETWEEN 1 AND 2
      AND COALESCE(jsonb_typeof(doc->'reuseTeamsOnceAllUsed'), 'boolean') = 'boolean'
    WHEN 'SQUARES' THEN (doc->>'maxSquaresPerEntry')::int BETWEEN 1 AND 100
    WHEN 'BRACKET' THEN TRUE
    ELSE FALSE
  END IS TRUE;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '#2120: rules missing a setting or out of range: %', bad;
  END IF;

  SELECT string_agg(id::text, ', ') INTO bad FROM rules_2120
  WHERE owner = 'template' AND doc ? 'maxEntriesPerSquad' AND jsonb_typeof(doc->'maxEntriesPerSquad') <> 'null'
    AND (doc->>'maxEntriesPerSquad')::int < 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '#2120: templates with an entries-per-team limit below 1: %', bad;
  END IF;

  -- A stale spread or scoring key that disagrees with the scoring row would be a lost setting.
  SELECT string_agg(r.owner || ' ' || r.id, ', ') INTO bad
  FROM rules_2120 r
  JOIN contest_scoring_configurations s ON s.id = r.scoring_configuration_id
  LEFT JOIN contest_scoring_game_points g ON g.configuration_id = s.id
  WHERE (r.doc ? 'againstTheSpread' AND (r.doc->>'againstTheSpread')::boolean
          IS DISTINCT FROM (g.pick_basis IS NOT DISTINCT FROM 'AGAINST_THE_SPREAD'))
     OR (r.doc->'scoring' ? 'scoringDefinition' AND r.doc->'scoring'->>'scoringDefinition' <> s.scoring_definition::text);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '#2120: rules whose stale spread or scoring keys disagree with their scoring row: %', bad;
  END IF;
END $$;

-- 2. The rules tables ---------------------------------------------------------------------------

CREATE TYPE "PrismaPickEmMode" AS ENUM ('STRAIGHT_UP', 'CONFIDENCE');
CREATE TYPE "PrismaSurvivorTeamReuse" AS ENUM ('NEVER', 'AGAIN_ONCE_ALL_USED');

CREATE TABLE "contest_rules_configurations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_type" "PrismaContestType" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_configurations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "contest_rules_tier_picks" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "picks_per_tier" INTEGER NOT NULL,
    "counted_scores" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_tier_picks_pkey" PRIMARY KEY ("configuration_id")
);

CREATE TABLE "contest_rules_budget_picks" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "roster_size" INTEGER NOT NULL,
    "counted_scores" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_budget_picks_pkey" PRIMARY KEY ("configuration_id")
);

CREATE TABLE "contest_rules_random_draws" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "picks_per_entry" INTEGER NOT NULL,
    "counted_scores" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_random_draws_pkey" PRIMARY KEY ("configuration_id")
);

CREATE TABLE "contest_rules_pick_ems" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "mode" "PrismaPickEmMode" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_pick_ems_pkey" PRIMARY KEY ("configuration_id")
);

CREATE TABLE "contest_rules_survivors" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "lives" INTEGER NOT NULL,
    "team_reuse" "PrismaSurvivorTeamReuse" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_survivors_pkey" PRIMARY KEY ("configuration_id")
);

CREATE TABLE "contest_rules_squares" (
    "configuration_id" UUID NOT NULL,
    "contest_type" "PrismaContestType" NOT NULL,
    "max_squares_per_entry" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_rules_squares_pkey" PRIMARY KEY ("configuration_id")
);

CREATE UNIQUE INDEX "contest_rules_configurations_id_contest_type_key" ON "contest_rules_configurations"("id", "contest_type");
CREATE UNIQUE INDEX "contest_rules_tier_picks_configuration_id_contest_type_key" ON "contest_rules_tier_picks"("configuration_id", "contest_type");
CREATE UNIQUE INDEX "contest_rules_budget_picks_configuration_id_contest_type_key" ON "contest_rules_budget_picks"("configuration_id", "contest_type");
CREATE UNIQUE INDEX "contest_rules_random_draws_configuration_id_contest_type_key" ON "contest_rules_random_draws"("configuration_id", "contest_type");
CREATE UNIQUE INDEX "contest_rules_pick_ems_configuration_id_contest_type_key" ON "contest_rules_pick_ems"("configuration_id", "contest_type");
CREATE UNIQUE INDEX "contest_rules_survivors_configuration_id_contest_type_key" ON "contest_rules_survivors"("configuration_id", "contest_type");
CREATE UNIQUE INDEX "contest_rules_squares_configuration_id_contest_type_key" ON "contest_rules_squares"("configuration_id", "contest_type");

ALTER TABLE "contest_rules_tier_picks" ADD CONSTRAINT "contest_rules_tier_picks_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contest_rules_budget_picks" ADD CONSTRAINT "contest_rules_budget_picks_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contest_rules_random_draws" ADD CONSTRAINT "contest_rules_random_draws_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contest_rules_pick_ems" ADD CONSTRAINT "contest_rules_pick_ems_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contest_rules_survivors" ADD CONSTRAINT "contest_rules_survivors_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contest_rules_squares" ADD CONSTRAINT "contest_rules_squares_configuration_id_contest_type_fkey" FOREIGN KEY ("configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each child holds only its own contest types' settings, in range.
ALTER TABLE "contest_rules_tier_picks" ADD CONSTRAINT contest_rules_tier_picks_type_check CHECK (contest_type IN ('TIERED'::"PrismaContestType", 'CLUTCH_CARD'::"PrismaContestType"));
ALTER TABLE "contest_rules_tier_picks" ADD CONSTRAINT contest_rules_tier_picks_range_check CHECK (picks_per_tier >= 1 AND counted_scores >= 1);
ALTER TABLE "contest_rules_budget_picks" ADD CONSTRAINT contest_rules_budget_picks_type_check CHECK (contest_type = 'BUDGET_PICK'::"PrismaContestType");
ALTER TABLE "contest_rules_budget_picks" ADD CONSTRAINT contest_rules_budget_picks_range_check CHECK (roster_size BETWEEN 1 AND 12 AND counted_scores >= 1);
ALTER TABLE "contest_rules_random_draws" ADD CONSTRAINT contest_rules_random_draws_type_check CHECK (contest_type = 'RANDOM_DRAW'::"PrismaContestType");
ALTER TABLE "contest_rules_random_draws" ADD CONSTRAINT contest_rules_random_draws_range_check CHECK (picks_per_entry BETWEEN 1 AND 12 AND counted_scores >= 1);
ALTER TABLE "contest_rules_pick_ems" ADD CONSTRAINT contest_rules_pick_ems_type_check CHECK (contest_type = 'PICK_EM'::"PrismaContestType");
ALTER TABLE "contest_rules_survivors" ADD CONSTRAINT contest_rules_survivors_type_check CHECK (contest_type = 'SURVIVOR'::"PrismaContestType");
ALTER TABLE "contest_rules_survivors" ADD CONSTRAINT contest_rules_survivors_range_check CHECK (lives BETWEEN 1 AND 2);
ALTER TABLE "contest_rules_squares" ADD CONSTRAINT contest_rules_squares_type_check CHECK (contest_type = 'SQUARES'::"PrismaContestType");
ALTER TABLE "contest_rules_squares" ADD CONSTRAINT contest_rules_squares_range_check CHECK (max_squares_per_entry BETWEEN 1 AND 100);

ALTER TABLE "contest_config_templates" ADD COLUMN "max_entries_per_squad" INTEGER,
ADD COLUMN "rules_configuration_id" UUID;
ALTER TABLE "contest_configurations" ADD COLUMN "rules_configuration_id" UUID;
ALTER TABLE "contest_config_templates" ADD CONSTRAINT contest_config_templates_max_entries_per_squad_check CHECK (max_entries_per_squad IS NULL OR max_entries_per_squad >= 1);

-- 3. Carry each owner's rules over ---------------------------------------------------------------

UPDATE contest_config_templates SET
  rules_configuration_id = gen_random_uuid(),
  max_entries_per_squad = CASE WHEN jsonb_typeof(config_json->'maxEntriesPerSquad') = 'number' THEN (config_json->>'maxEntriesPerSquad')::int END;
UPDATE contest_configurations SET rules_configuration_id = gen_random_uuid();

CREATE TEMP TABLE carried_2120 AS
  SELECT t.rules_configuration_id AS id, t.contest_type, t.config_json AS doc FROM contest_config_templates t
  UNION ALL
  SELECT c.rules_configuration_id, k.contest_type, c.config_json FROM contest_configurations c JOIN contests k ON k.id = c.contest_id;

INSERT INTO contest_rules_configurations (id, contest_type, updated_at)
  SELECT id, contest_type, CURRENT_TIMESTAMP FROM carried_2120;
INSERT INTO contest_rules_tier_picks (configuration_id, contest_type, picks_per_tier, counted_scores, updated_at)
  SELECT id, contest_type, (doc->>'picksPerTier')::int, (doc->>'countedScores')::int, CURRENT_TIMESTAMP
  FROM carried_2120 WHERE contest_type IN ('TIERED', 'CLUTCH_CARD');
INSERT INTO contest_rules_budget_picks (configuration_id, contest_type, roster_size, counted_scores, updated_at)
  SELECT id, contest_type, (doc->>'rosterSize')::int, (doc->>'countedScores')::int, CURRENT_TIMESTAMP
  FROM carried_2120 WHERE contest_type = 'BUDGET_PICK';
INSERT INTO contest_rules_random_draws (configuration_id, contest_type, picks_per_entry, counted_scores, updated_at)
  SELECT id, contest_type, (doc->>'picksPerEntry')::int, (doc->>'countedScores')::int, CURRENT_TIMESTAMP
  FROM carried_2120 WHERE contest_type = 'RANDOM_DRAW';
INSERT INTO contest_rules_pick_ems (configuration_id, contest_type, mode, updated_at)
  SELECT id, contest_type, (doc->>'mode')::"PrismaPickEmMode", CURRENT_TIMESTAMP
  FROM carried_2120 WHERE contest_type = 'PICK_EM';
-- A survivor's defaults, applied once here and stored: one life, teams usable again once all are used.
INSERT INTO contest_rules_survivors (configuration_id, contest_type, lives, team_reuse, updated_at)
  SELECT id, contest_type, COALESCE((doc->>'lives')::int, 1),
    CASE WHEN COALESCE((doc->>'reuseTeamsOnceAllUsed')::boolean, TRUE) THEN 'AGAIN_ONCE_ALL_USED'::"PrismaSurvivorTeamReuse" ELSE 'NEVER'::"PrismaSurvivorTeamReuse" END,
    CURRENT_TIMESTAMP
  FROM carried_2120 WHERE contest_type = 'SURVIVOR';
INSERT INTO contest_rules_squares (configuration_id, contest_type, max_squares_per_entry, updated_at)
  SELECT id, contest_type, (doc->>'maxSquaresPerEntry')::int, CURRENT_TIMESTAMP
  FROM carried_2120 WHERE contest_type = 'SQUARES';

DROP TABLE carried_2120;

-- 4. The owners point at their rules, and the JSON goes ------------------------------------------

ALTER TABLE "contest_config_templates" ALTER COLUMN "rules_configuration_id" SET NOT NULL;
ALTER TABLE "contest_configurations" ALTER COLUMN "rules_configuration_id" SET NOT NULL;

CREATE UNIQUE INDEX "contest_config_templates_rules_configuration_id_key" ON "contest_config_templates"("rules_configuration_id");
CREATE UNIQUE INDEX "contest_config_templates_rules_configuration_id_contest_typ_key" ON "contest_config_templates"("rules_configuration_id", "contest_type");
CREATE UNIQUE INDEX "contest_configurations_rules_configuration_id_key" ON "contest_configurations"("rules_configuration_id");

ALTER TABLE "contest_configurations" ADD CONSTRAINT "contest_configurations_rules_configuration_id_fkey" FOREIGN KEY ("rules_configuration_id") REFERENCES "contest_rules_configurations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "contest_config_templates" ADD CONSTRAINT "contest_config_templates_rules_configuration_id_contest_ty_fkey" FOREIGN KEY ("rules_configuration_id", "contest_type") REFERENCES "contest_rules_configurations"("id", "contest_type") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "contest_config_templates" DROP COLUMN "config_json";
ALTER TABLE "contest_configurations" DROP COLUMN "config_json";
