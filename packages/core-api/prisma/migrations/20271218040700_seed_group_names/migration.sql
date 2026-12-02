-- 10h.2f.1 (#2350): a match holds its seed group's id instead of a copy of its name, a seed group
-- may take a name of its own each Season, and every competition whose brackets play in regions,
-- conferences or draw quarters has seed groups to hold them.

-- 1. Which groups take a Season name. Every existing group says so explicitly: none of them does.
ALTER TABLE "sport_league_competition_seed_groups" ADD COLUMN "named_per_season" BOOLEAN;
UPDATE "sport_league_competition_seed_groups" SET "named_per_season" = false;

-- 2. MLS's two conferences, which its playoff bracket is split by. Skipped where MLS is missing.
INSERT INTO "sport_league_conferences" ("sport_league_id", "code", "name", "description", "display_order", "updated_at")
SELECT l."id", v."code", v."name", v."description", v."display_order", CURRENT_TIMESTAMP
FROM (VALUES
  ('EAST', 'Eastern Conference', 'MLS''s Eastern Conference: its clubs seed one half of the MLS Cup Playoffs bracket.', 1),
  ('WEST', 'Western Conference', 'MLS''s Western Conference: its clubs seed the other half of the MLS Cup Playoffs bracket.', 2)
) AS v("code", "name", "description", "display_order")
JOIN "sport_leagues" l ON l."id" = '1d4245e7-27e5-4386-bb2f-fad87ef7b8e5'
ON CONFLICT DO NOTHING;

-- 3. The seed groups of every other competition whose brackets play in groups. A March Madness
-- quarter is timeless: REGION_1's winner meets REGION_2's in the first national semifinal and
-- REGION_3's meets REGION_4's in the second; its name ("East", a host city) is the Season's. A draw
-- quarter's name holds every year. A league or competition missing from this database is skipped.
CREATE TEMPORARY TABLE "new_seed_groups" ("sport_league_id" UUID, "competition_code" TEXT, "code" TEXT, "name" TEXT, "description" TEXT, "order_index" INT, "conference_code" TEXT, "named_per_season" BOOLEAN) ON COMMIT DROP;
INSERT INTO "new_seed_groups"
SELECT l."league_id"::UUID, 'POSTSEASON', 'REGION_' || q."n", 'Region ' || q."n",
  'Quarter ' || q."n" || ' of the bracket, named each Season for the region the selection committee places there. '
    || CASE WHEN q."n" IN (1, 2) THEN 'Its winner meets Region ' || (3 - q."n") || '''s in the first national semifinal.'
       ELSE 'Its winner meets Region ' || (7 - q."n") || '''s in the second national semifinal.' END,
  q."n", NULL, true
FROM (VALUES
  ('4d18eb42-0049-425e-a8f2-2122324123fc'), -- NCAA Men's Basketball
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46'), -- NCAA Women's Basketball
  ('991e40bf-cf2c-440e-b983-3d5d88ffa782'), -- NCAA Men's Hockey
  ('28014434-2aa7-4950-af84-f952a7e81f42')  -- NCAA Women's Soccer
) AS l("league_id")
CROSS JOIN (VALUES (1), (2), (3), (4)) AS q("n");
INSERT INTO "new_seed_groups"
SELECT l."league_id"::UUID, l."competition_code", q."code", q."name",
  'The ' || lower(q."name") || ' of a singles draw, as the draw is published: a seeded player''s path to the semifinal stays inside it.',
  q."n", NULL, false
FROM (VALUES
  ('bc8c3afb-4a18-4bbf-ae4b-79d94b795ab6', 'POSTSEASON'), -- NCAA Men's Tennis
  ('0ee056ee-ae8b-400d-ba8d-b88e944ff8d3', 'POSTSEASON'), -- NCAA Women's Tennis
  ('6fa88e2c-e828-40f4-9ba1-be3302e54d18', 'REGULAR'),    -- ATP
  ('89753830-f4b5-4c3e-8f30-8dac2465061b', 'REGULAR')     -- WTA
) AS l("league_id", "competition_code")
CROSS JOIN (VALUES (1, 'TOP_QUARTER', 'Top quarter'), (2, 'SECOND_QUARTER', 'Second quarter'), (3, 'THIRD_QUARTER', 'Third quarter'), (4, 'BOTTOM_QUARTER', 'Bottom quarter')) AS q("n", "code", "name");
INSERT INTO "new_seed_groups" VALUES
  ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'POSTSEASON', 'EAST', 'Eastern Conference', 'The Eastern Conference''s playoff clubs, by bracket position as the league publishes its bracket.', 1, 'EAST', false),
  ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'POSTSEASON', 'WEST', 'Western Conference', 'The Western Conference''s playoff clubs, by bracket position as the league publishes its bracket.', 2, 'WEST', false);

INSERT INTO "sport_league_competition_seed_groups" ("sport_league_id", "sport_league_competition_id", "code", "name", "description", "order_index", "conference_id", "named_per_season", "updated_at")
SELECT g."sport_league_id", c."id", g."code", g."name", g."description", g."order_index", conf."id", g."named_per_season", CURRENT_TIMESTAMP
FROM "new_seed_groups" g
JOIN "sport_league_competitions" c ON c."sport_league_id" = g."sport_league_id" AND c."code" = g."competition_code"
LEFT JOIN "sport_league_conferences" conf ON conf."sport_league_id" = g."sport_league_id" AND conf."code" = g."conference_code";

ALTER TABLE "sport_league_competition_seed_groups" ALTER COLUMN "named_per_season" SET NOT NULL;

-- 4. A seed group's name in one Season.
CREATE UNIQUE INDEX "sport_league_season_competitions_competition_id_key" ON "sport_league_season_competitions"("sport_league_competition_id", "id");

CREATE TABLE "sport_league_season_competition_seed_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_season_competition_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_seed_groups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sport_league_season_seed_groups_season_competition_idx" ON "sport_league_season_competition_seed_groups"("sport_league_competition_id", "sport_league_season_competition_id");
CREATE INDEX "sport_league_season_seed_groups_seed_group_idx" ON "sport_league_season_competition_seed_groups"("sport_league_competition_id", "seed_group_id");
CREATE UNIQUE INDEX "sport_league_season_seed_groups_group_key" ON "sport_league_season_competition_seed_groups"("sport_league_season_competition_id", "seed_group_id");

ALTER TABLE "sport_league_season_competition_seed_groups" ADD CONSTRAINT "sport_league_season_seed_groups_season_competition_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_season_competition_id") REFERENCES "sport_league_season_competitions"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sport_league_season_competition_seed_groups" ADD CONSTRAINT "sport_league_season_seed_groups_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sport_league_season_competition_seed_groups" ADD CONSTRAINT "sport_league_season_seed_groups_name_present" CHECK (btrim("name") <> '');

-- 5. A match's seed group, in place of the copied region label.
ALTER TABLE "sport_event_round_matches" ADD COLUMN "seed_group_id" UUID;
CREATE INDEX "sport_event_round_matches_seed_group_id_idx" ON "sport_event_round_matches"("seed_group_id");
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_seed_group_id_fkey" FOREIGN KEY ("seed_group_id") REFERENCES "sport_league_competition_seed_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One-time backfill of the stored labels: the group of the event's own competition whose name or
-- code is the label, ignoring case, where exactly one is. A label no group matches is listed and
-- left null, never guessed. Nothing reads a label by name after this migration.
CREATE TEMPORARY TABLE "match_label_groups" ON COMMIT DROP AS
SELECT m."id" AS "match_id", m."region_label", g."id" AS "seed_group_id"
FROM "sport_event_round_matches" m
JOIN "sport_event_rounds" r ON r."id" = m."sport_event_round_id"
JOIN "sport_event_slots" es ON es."id" = r."sport_event_slot_id"
JOIN "sport_league_season_competition_slots" ss ON ss."id" = es."sport_league_season_competition_slot_id"
JOIN "sport_league_competition_slots" cs ON cs."id" = ss."sport_league_competition_slot_id"
JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = cs."sport_league_competition_id"
  AND (lower(g."name") = lower(m."region_label") OR lower(g."code") = lower(m."region_label"))
WHERE m."region_label" IS NOT NULL;

UPDATE "sport_event_round_matches" m SET "seed_group_id" = one."seed_group_id"
FROM (
  SELECT "match_id", min("seed_group_id"::TEXT)::UUID AS "seed_group_id"
  FROM "match_label_groups" GROUP BY "match_id" HAVING count(*) = 1
) one
WHERE m."id" = one."match_id";

DO $$
DECLARE unmatched RECORD;
BEGIN
  FOR unmatched IN
    SELECT m."region_label", count(*) AS "matches"
    FROM "sport_event_round_matches" m
    WHERE m."region_label" IS NOT NULL AND m."seed_group_id" IS NULL
    GROUP BY m."region_label" ORDER BY m."region_label"
  LOOP
    RAISE NOTICE 'No seed group for region label "%" (% match(es)); left without a group.', unmatched."region_label", unmatched."matches";
  END LOOP;
END $$;

ALTER TABLE "sport_event_round_matches" DROP COLUMN "region_label";
