-- 10h.2f.2 (#2350): where a play-in match's winner or loser goes, as one Season link table any
-- competition with a play-in uses: the NCAA's First Four winners into their round-of-64 seats, set
-- each Season with the seats, and (10h.2h) the NBA's play-in. A PLAY_IN seat may hold no seed line
-- of its own: the NCAA's First Four lines change every year, so its seats are timeless match places
-- and a team there takes the seed of the seat its match's winner is linked to.

-- CreateEnum
CREATE TYPE "PrismaPlayInOutcome" AS ENUM ('WINNER', 'LOSER');

-- AlterTable
ALTER TABLE "sport_league_competition_slot_bracket_seats" ALTER COLUMN "seed_group_id" DROP NOT NULL,
ALTER COLUMN "seed" DROP NOT NULL;

-- AlterTable
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ALTER COLUMN "seed_group_id" DROP NOT NULL,
ALTER COLUMN "seed" DROP NOT NULL;

-- CreateTable
CREATE TABLE "sport_league_season_competition_play_in_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_season_competition_id" UUID NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "match_number" INTEGER NOT NULL,
    "outcome" "PrismaPlayInOutcome" NOT NULL,
    "to_season_seat_id" UUID,
    "to_match_number" INTEGER,
    "to_side_number" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_play_in_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sport_league_season_play_in_links_season_slot_idx" ON "sport_league_season_competition_play_in_links"("sport_league_season_competition_id", "season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_play_in_links_source_key" ON "sport_league_season_competition_play_in_links"("season_slot_id", "match_number", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_play_in_links_side_key" ON "sport_league_season_competition_play_in_links"("season_slot_id", "to_match_number", "to_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_play_in_links_seat_key" ON "sport_league_season_competition_play_in_links"("sport_league_season_competition_id", "to_season_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_competition_id_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_season_competition_id_key" ON "sport_league_season_competition_slots"("sport_league_season_competition_id", "id");

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_season_slot_fkey" FOREIGN KEY ("sport_league_season_competition_id", "season_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_to_seat_fkey" FOREIGN KEY ("sport_league_season_competition_id", "to_season_seat_id") REFERENCES "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A seat holds a seed line, or (a PLAY_IN seat) none: both or neither.
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_line_check" CHECK (("seed_group_id" IS NULL) = ("seed" IS NULL));
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_seed_line_check" CHECK (("seed_group_id" IS NULL) = ("seed" IS NULL));

-- A link has exactly one target, a seat or a match side; a LOSER link never fills a seat; numbers count from 1.
ALTER TABLE "sport_league_season_competition_play_in_links" ADD CONSTRAINT "sport_league_season_play_in_links_target_check" CHECK (
  ("to_match_number" IS NULL) = ("to_side_number" IS NULL)
  AND num_nonnulls("to_season_seat_id", "to_match_number") = 1
  AND ("outcome" = 'WINNER' OR "to_season_seat_id" IS NULL)
  AND "match_number" >= 1
  AND ("to_match_number" IS NULL OR "to_match_number" >= 1)
  AND ("to_side_number" IS NULL OR "to_side_number" IN (1, 2))
);

-- The NCAA men's and women's First Four: four play-in matches, two seats each, with no seed line
-- (it changes every year). Each Season a root admin seats the eight teams and links each match's
-- winner to the round-of-64 seat it fills, from the committee's bracket. A league, competition or
-- slot missing from this database is skipped.
INSERT INTO "sport_league_competition_slot_bracket_seats" ("sport_league_competition_id", "sport_league_competition_slot_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT c."id", s."id", NULL, NULL, m."match_number", m."side_number", CURRENT_TIMESTAMP
FROM (VALUES
  ('4d18eb42-0049-425e-a8f2-2122324123fc'), -- NCAA Men's Basketball
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46')  -- NCAA Women's Basketball
) AS l("league_id")
JOIN "sport_league_competitions" c ON c."sport_league_id" = l."league_id"::UUID AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = 'PLAY_IN'
CROSS JOIN (VALUES (1, 1), (1, 2), (2, 1), (2, 2), (3, 1), (3, 2), (4, 1), (4, 2)) AS m("match_number", "side_number")
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_competition_slot_bracket_seats" have WHERE have."sport_league_competition_slot_id" = s."id");

-- Every existing Season slot of those play-in definitions takes a copy of its seats, no team yet.
INSERT INTO "sport_league_season_competition_slot_bracket_seats" ("sport_league_id", "sport_league_competition_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id", "sport_league_season_id", "sport_league_season_competition_id", "is_test_data", "definition_seat_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT ss."sport_league_id", seat."sport_league_competition_id", seat."sport_league_competition_slot_id", ss."id", ss."sport_league_season_id", ss."sport_league_season_competition_id", ss."is_test_data", seat."id", NULL, NULL, seat."match_number", seat."starting_side_number", CURRENT_TIMESTAMP
FROM "sport_league_competition_slot_bracket_seats" seat
JOIN "sport_league_competition_slots" s ON s."id" = seat."sport_league_competition_slot_id" AND s."key" = 'PLAY_IN'
JOIN "sport_league_competitions" c ON c."id" = s."sport_league_competition_id" AND c."code" = 'POSTSEASON'
  AND c."sport_league_id" IN ('4d18eb42-0049-425e-a8f2-2122324123fc', 'ec248e1f-4468-4ecf-a9cf-51e02eebbf46')
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = seat."sport_league_competition_slot_id"
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_season_competition_slot_bracket_seats" have WHERE have."definition_seat_id" = seat."id" AND have."sport_league_season_competition_slot_id" = ss."id");
