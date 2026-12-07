-- #2666 part 1: one ChampionshipYear row per year, held by FK from every table that names a
-- year on its own (a contest and its finishes are held to their Season's year by their existing
-- composite keys). The id is the year itself. Every year already named gets its row.
CREATE TABLE "championship_years" (
    "id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "championship_years_pkey" PRIMARY KEY ("id")
);

INSERT INTO "championship_years" ("id")
SELECT "championship_year" FROM "sport_league_seasons"
UNION SELECT "championship_year" FROM "league_championship_years"
UNION SELECT "championship_year" FROM "email_subject_league_years"
UNION SELECT "championship_year" FROM "league_year_reviews";

CREATE INDEX "sport_league_seasons_championship_year_idx" ON "sport_league_seasons"("championship_year");
CREATE INDEX "league_championship_years_championship_year_idx" ON "league_championship_years"("championship_year");
CREATE INDEX "email_subject_league_years_championship_year_idx" ON "email_subject_league_years"("championship_year");

ALTER TABLE "sport_league_seasons" ADD CONSTRAINT "sport_league_seasons_championship_year_fkey" FOREIGN KEY ("championship_year") REFERENCES "championship_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "league_championship_years" ADD CONSTRAINT "league_championship_years_championship_year_fkey" FOREIGN KEY ("championship_year") REFERENCES "championship_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_championship_year_fkey" FOREIGN KEY ("championship_year") REFERENCES "championship_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Derek 12-06: a year settles 48 hours after its last slot ends, so late stat corrections are
-- read for 48 hours (was 120).
UPDATE "provider_leagues" SET "stat_correction_hours" = 48;
