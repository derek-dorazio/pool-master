-- League model 10h-2a (#2182): seeded brackets move into the model. A postseason competition's
-- seed groups are the groups it seeds its teams by (the AFC; MLB's American League division
-- winners and wild cards; the NHL's divisions and each conference's wild cards); a seed is a
-- team's place in its group. A group links the conference or division whose teams it seeds, so no
-- group is matched by name, and a division only with its own conference.

-- CreateTable
CREATE TABLE "sport_league_competition_seed_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "order_index" INTEGER NOT NULL,
    "conference_id" UUID,
    "division_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_seed_groups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sport_league_competition_seed_groups_sport_league_id_sport__idx" ON "sport_league_competition_seed_groups"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_competition_seed_groups_sport_league_id_confer_idx" ON "sport_league_competition_seed_groups"("sport_league_id", "conference_id", "division_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_code_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_order_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "order_index");

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_competition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_division_fkey" FOREIGN KEY ("sport_league_id", "conference_id", "division_id") REFERENCES "sport_league_conference_divisions"("sport_league_id", "conference_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Checks: codes are codes, orders count from 1, and a division comes with its conference (a
-- composite foreign key with a null column is not checked, so this keeps the division key whole).
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9_]*$');
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_order_positive" CHECK ("order_index" >= 1);
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_division_in_conference" CHECK ("division_id" IS NULL OR "conference_id" IS NOT NULL);

-- Seed: each postseason's groups. A league or competition missing from this database is skipped.
CREATE TEMPORARY TABLE "seed_groups" ("sport_league_id" UUID, "competition_code" TEXT, "code" TEXT, "name" TEXT, "description" TEXT, "order_index" INT, "conference_code" TEXT, "division_code" TEXT) ON COMMIT DROP;
INSERT INTO "seed_groups" VALUES
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'AFC', 'AFC', 'The AFC''s seven playoff teams, seeded 1 to 7; the 1 seed has a bye.', 1, 'AFC', NULL),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'NFC', 'NFC', 'The NFC''s seven playoff teams, seeded 1 to 7; the 1 seed has a bye.', 2, 'NFC', NULL),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'EAST', 'Eastern Conference', 'The Eastern Conference''s eight playoff teams, seeded 1 to 8; the 7 and 8 come from the play-in.', 1, 'EAST', NULL),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'WEST', 'Western Conference', 'The Western Conference''s eight playoff teams, seeded 1 to 8; the 7 and 8 come from the play-in.', 2, 'WEST', NULL),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'LEAGUE', 'WNBA', 'The WNBA''s eight playoff teams, seeded 1 to 8 across the league.', 1, NULL, NULL),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'AL_DIVISION_WINNERS', 'American League Division Winners', 'The American League''s three division winners, seeded 1 to 3; the 1 and 2 seeds have byes.', 1, 'AL', NULL),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'AL_WILD_CARD', 'American League Wild Card', 'The American League''s three wild cards, seeded 4 to 6 after the division winners.', 2, 'AL', NULL),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'NL_DIVISION_WINNERS', 'National League Division Winners', 'The National League''s three division winners, seeded 1 to 3; the 1 and 2 seeds have byes.', 3, 'NL', NULL),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'NL_WILD_CARD', 'National League Wild Card', 'The National League''s three wild cards, seeded 4 to 6 after the division winners.', 4, 'NL', NULL),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ATLANTIC', 'Atlantic Division', 'The Atlantic Division''s top three teams, seeded 1 to 3 in the division.', 1, 'EAST', 'ATLANTIC'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'METROPOLITAN', 'Metropolitan Division', 'The Metropolitan Division''s top three teams, seeded 1 to 3 in the division.', 2, 'EAST', 'METROPOLITAN'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'EAST_WILD_CARD', 'Eastern Conference Wild Card', 'The Eastern Conference''s two wild cards; each plays a division winner in the first round.', 3, 'EAST', NULL),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'CENTRAL', 'Central Division', 'The Central Division''s top three teams, seeded 1 to 3 in the division.', 4, 'WEST', 'CENTRAL'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'PACIFIC', 'Pacific Division', 'The Pacific Division''s top three teams, seeded 1 to 3 in the division.', 5, 'WEST', 'PACIFIC'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'WEST_WILD_CARD', 'Western Conference Wild Card', 'The Western Conference''s two wild cards; each plays a division winner in the first round.', 6, 'WEST', NULL),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'NATIONAL', 'College Football Playoff', 'The College Football Playoff''s field, seeded 1 to 12 by the selection committee.', 1, NULL, NULL);

INSERT INTO "sport_league_competition_seed_groups" ("sport_league_id", "sport_league_competition_id", "code", "name", "description", "order_index", "conference_id", "division_id", "updated_at")
SELECT g."sport_league_id", c."id", g."code", g."name", g."description", g."order_index", conf."id", div."id", CURRENT_TIMESTAMP
FROM "seed_groups" g
JOIN "sport_league_competitions" c ON c."sport_league_id" = g."sport_league_id" AND c."code" = g."competition_code"
LEFT JOIN "sport_league_conferences" conf ON conf."sport_league_id" = g."sport_league_id" AND conf."code" = g."conference_code"
LEFT JOIN "sport_league_conference_divisions" div ON div."conference_id" = conf."id" AND div."code" = g."division_code";
