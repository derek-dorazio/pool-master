-- Points and championship profiles (20e, #2035). A league's points table becomes a points profile
-- it picks: a platform one (Standard, Top ten, Field beaten) or its own custom points, a profile row
-- owned by the league. Profiles are select-only (#2364), so a crowned cup and a closed year freeze
-- theirs by id. A league also picks which finishes its championship counts (All contests or Cup
-- contests). A finish's points are worked out on read from the profile in force, so the stored
-- points go.

-- CreateEnum
CREATE TYPE "PrismaPointsProfileKind" AS ENUM ('TABLE', 'FIELD_BEATEN');

-- CreateEnum
CREATE TYPE "PrismaChampionshipCounting" AS ENUM ('ALL_FINISHES', 'CUP_CONTESTS');

-- CreateTable
CREATE TABLE "platform_points_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50),
    "kind" "PrismaPointsProfileKind" NOT NULL,
    "points_after_table" INTEGER NOT NULL DEFAULT 0,
    "owner_league_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_points_profiles_pkey" PRIMARY KEY ("id"),
    -- A platform profile has a code and no owner; a league's own has an owner and no code.
    CONSTRAINT "platform_points_profiles_owner_check" CHECK (("owner_league_id" IS NULL) = ("code" IS NOT NULL)),
    CONSTRAINT "platform_points_profiles_after_check" CHECK ("points_after_table" >= 0)
);

-- CreateTable
CREATE TABLE "platform_points_profile_places" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_points_profile_id" UUID NOT NULL,
    "place" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,

    CONSTRAINT "platform_points_profile_places_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_points_profile_places_range_check" CHECK ("place" >= 1 AND "points" >= 0)
);

-- CreateTable
CREATE TABLE "platform_championship_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "counting" "PrismaChampionshipCounting" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_championship_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_points_profiles_code_key" ON "platform_points_profiles"("code");

-- CreateIndex
CREATE INDEX "platform_points_profiles_owner_league_id_idx" ON "platform_points_profiles"("owner_league_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_points_profile_places_platform_points_profile_id_p_key" ON "platform_points_profile_places"("platform_points_profile_id", "place");

-- CreateIndex
CREATE UNIQUE INDEX "platform_championship_profiles_code_key" ON "platform_championship_profiles"("code");

-- AddForeignKey
ALTER TABLE "platform_points_profiles" ADD CONSTRAINT "platform_points_profiles_owner_league_id_fkey" FOREIGN KEY ("owner_league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_points_profile_places" ADD CONSTRAINT "platform_points_profile_places_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The platform profiles, with the ids the schema's defaults name: Standard and All contests are
-- what a new league starts on.
INSERT INTO "platform_points_profiles" ("id", "code", "kind", "points_after_table") VALUES
    ('a0000000-0000-4000-8000-000000000001', 'STANDARD', 'TABLE', 5),
    ('a0000000-0000-4000-8000-000000000002', 'TOP_TEN', 'TABLE', 0),
    ('a0000000-0000-4000-8000-000000000003', 'FIELD_BEATEN', 'FIELD_BEATEN', 0);

INSERT INTO "platform_points_profile_places" ("platform_points_profile_id", "place", "points")
SELECT 'a0000000-0000-4000-8000-000000000001'::uuid, t."place"::int, t."points"
FROM unnest(ARRAY[100, 80, 65, 55, 48, 42, 37, 33, 30, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7]) WITH ORDINALITY AS t("points", "place")
UNION ALL
SELECT 'a0000000-0000-4000-8000-000000000002'::uuid, t."place"::int, t."points"
FROM unnest(ARRAY[25, 18, 15, 12, 10, 8, 6, 4, 2, 1]) WITH ORDINALITY AS t("points", "place");

INSERT INTO "platform_championship_profiles" ("id", "code", "counting") VALUES
    ('b0000000-0000-4000-8000-000000000001', 'ALL_CONTESTS', 'ALL_FINISHES'),
    ('b0000000-0000-4000-8000-000000000002', 'CUP_CONTESTS', 'CUP_CONTESTS');

-- Each league's custom points, and each crowned cup's, become a profile the league owns: one per
-- distinct list in the league, so a cup crowned on the league's current custom points shares it.
CREATE TABLE "custom_points_lists" AS
SELECT "league_id", "points", gen_random_uuid() AS "profile_id"
FROM (
    SELECT "id" AS "league_id", "cup_custom_points" AS "points" FROM "leagues" WHERE "cup_points_scale" = 'CUSTOM'
    UNION
    SELECT "league_id", "crowned_custom_points" FROM "cups" WHERE "crowned_points_scale" = 'CUSTOM'
) AS "lists";

INSERT INTO "platform_points_profiles" ("id", "kind", "points_after_table", "owner_league_id")
SELECT "profile_id", 'TABLE', 0, "league_id" FROM "custom_points_lists";

INSERT INTO "platform_points_profile_places" ("platform_points_profile_id", "place", "points")
SELECT l."profile_id", t."place"::int, t."points"
FROM "custom_points_lists" l, unnest(l."points") WITH ORDINALITY AS t("points", "place");

-- The league picks the profile its scale named.
ALTER TABLE "leagues" ADD COLUMN "platform_points_profile_id" UUID NOT NULL DEFAULT 'a0000000-0000-4000-8000-000000000001'::uuid,
ADD COLUMN "platform_championship_profile_id" UUID NOT NULL DEFAULT 'b0000000-0000-4000-8000-000000000001'::uuid;

UPDATE "leagues" SET "platform_points_profile_id" = 'a0000000-0000-4000-8000-000000000002' WHERE "cup_points_scale" = 'TOP_TEN';
UPDATE "leagues" SET "platform_points_profile_id" = 'a0000000-0000-4000-8000-000000000003' WHERE "cup_points_scale" = 'FIELD_BEATEN';
UPDATE "leagues" g SET "platform_points_profile_id" = l."profile_id"
FROM "custom_points_lists" l
WHERE g."cup_points_scale" = 'CUSTOM' AND l."league_id" = g."id" AND l."points" = g."cup_custom_points";

-- A crowned cup holds the profile its frozen scale named.
ALTER TABLE "cups" ADD COLUMN "crowned_points_profile_id" UUID;

UPDATE "cups" SET "crowned_points_profile_id" = CASE "crowned_points_scale"
    WHEN 'STANDARD' THEN 'a0000000-0000-4000-8000-000000000001'::uuid
    WHEN 'TOP_TEN' THEN 'a0000000-0000-4000-8000-000000000002'::uuid
    WHEN 'FIELD_BEATEN' THEN 'a0000000-0000-4000-8000-000000000003'::uuid
END
WHERE "crowned_points_scale" IN ('STANDARD', 'TOP_TEN', 'FIELD_BEATEN');
UPDATE "cups" c SET "crowned_points_profile_id" = l."profile_id"
FROM "custom_points_lists" l
WHERE c."crowned_points_scale" = 'CUSTOM' AND l."league_id" = c."league_id" AND l."points" = c."crowned_custom_points";

-- A closed year freezes the profiles in force when it closed. Its finishes were scored on the
-- league's table as it stood, which is the league's table now: the closest record there is.
ALTER TABLE "league_championship_years" ADD COLUMN "platform_points_profile_id" UUID,
ADD COLUMN "platform_championship_profile_id" UUID;

UPDATE "league_championship_years" y SET
    "platform_points_profile_id" = g."platform_points_profile_id",
    "platform_championship_profile_id" = g."platform_championship_profile_id"
FROM "leagues" g
WHERE g."id" = y."league_id";

ALTER TABLE "league_championship_years" ALTER COLUMN "platform_points_profile_id" SET NOT NULL,
ALTER COLUMN "platform_championship_profile_id" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_platform_championship_profile_id_fkey" FOREIGN KEY ("platform_championship_profile_id") REFERENCES "platform_championship_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cups" ADD CONSTRAINT "cups_crowned_points_profile_id_fkey" FOREIGN KEY ("crowned_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_platform_points_profile_id_fkey" FOREIGN KEY ("platform_points_profile_id") REFERENCES "platform_points_profiles"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_platform_championship_profile_id_fkey" FOREIGN KEY ("platform_championship_profile_id") REFERENCES "platform_championship_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The working list, the old columns, their checks and the scale type go.
DROP TABLE "custom_points_lists";
ALTER TABLE "leagues" DROP CONSTRAINT "leagues_cup_custom_points_check";
ALTER TABLE "cups" DROP CONSTRAINT "cups_crowned_check";

ALTER TABLE "leagues" DROP COLUMN "cup_points_scale", DROP COLUMN "cup_custom_points";
ALTER TABLE "cups" DROP COLUMN "crowned_points_scale", DROP COLUMN "crowned_custom_points";
ALTER TABLE "contest_squad_finishes" DROP COLUMN "points";

DROP TYPE "PrismaCupPointsScale";

-- A crowned cup has its crowning time and its frozen profile; an open one has neither.
ALTER TABLE "cups" ADD CONSTRAINT "cups_crowned_check" CHECK (
    (("status" = 'CROWNED') = ("crowned_at" IS NOT NULL))
    AND (("status" = 'CROWNED') = ("crowned_points_profile_id" IS NOT NULL))
);

-- The profile foreign keys, which removing a league's own points profile checks.
CREATE INDEX "cups_crowned_points_profile_id_idx" ON "cups"("crowned_points_profile_id");
CREATE INDEX "league_championship_years_platform_points_profile_id_idx" ON "league_championship_years"("platform_points_profile_id");
CREATE INDEX "league_championship_years_platform_championship_profile_id_idx" ON "league_championship_years"("platform_championship_profile_id");
CREATE INDEX "leagues_platform_points_profile_id_idx" ON "leagues"("platform_points_profile_id");
CREATE INDEX "leagues_platform_championship_profile_id_idx" ON "leagues"("platform_championship_profile_id");
