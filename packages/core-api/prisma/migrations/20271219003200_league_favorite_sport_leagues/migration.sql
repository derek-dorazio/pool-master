-- #2709: a league's favorite sport leagues replace the sport leagues its commissioners muted.
-- Favorites never restrict anything; event emails go for favorites only while a league has any.
CREATE TABLE "league_favorite_sport_leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "sport_league_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "league_favorite_sport_leagues_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "league_favorite_sport_leagues_sport_league_id_idx" ON "league_favorite_sport_leagues"("sport_league_id");

CREATE UNIQUE INDEX "league_favorite_sport_leagues_league_id_sport_league_id_key" ON "league_favorite_sport_leagues"("league_id", "sport_league_id");

ALTER TABLE "league_favorite_sport_leagues" ADD CONSTRAINT "league_favorite_sport_leagues_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "league_favorite_sport_leagues" ADD CONSTRAINT "league_favorite_sport_leagues_sport_league_id_fkey" FOREIGN KEY ("sport_league_id") REFERENCES "sport_leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A league that muted some sport leagues heard about every other one: those become its
-- favorites, so it keeps hearing about exactly the same events. A league that muted none gets no
-- favorites, which still means every sport league.
INSERT INTO "league_favorite_sport_leagues" ("league_id", "sport_league_id")
SELECT "leagues"."id", "sport_leagues"."id"
FROM "leagues"
CROSS JOIN "sport_leagues"
WHERE cardinality("leagues"."muted_sport_league_ids") > 0
  AND NOT ("sport_leagues"."id" = ANY("leagues"."muted_sport_league_ids"));

ALTER TABLE "leagues" DROP COLUMN "muted_sport_league_ids";
