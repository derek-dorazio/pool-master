-- League model 10h-2a (#2182): seeded brackets move into the model. A postseason competition's
-- seed groups are the groups it seeds its teams by (the AFC, MLB's American League, the NHL's
-- Eastern Conference); a seed is a team's place in its group as the league publishes its bracket.
-- A group links the conference whose teams it seeds, so no group is matched by name.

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
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_seed_groups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sport_league_competition_seed_groups_sport_league_id_sport__idx" ON "sport_league_competition_seed_groups"("sport_league_id", "sport_league_competition_id");

-- CreateIndex
CREATE INDEX "sport_league_competition_seed_groups_sport_league_id_confer_idx" ON "sport_league_competition_seed_groups"("sport_league_id", "conference_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_code_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_order_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "order_index");

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_competition_fkey" FOREIGN KEY ("sport_league_id", "sport_league_competition_id") REFERENCES "sport_league_competitions"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_conference_fkey" FOREIGN KEY ("sport_league_id", "conference_id") REFERENCES "sport_league_conferences"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checks: codes are codes, and orders count from 1.
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9_]*$');
ALTER TABLE "sport_league_competition_seed_groups" ADD CONSTRAINT "sport_league_competition_seed_groups_order_positive" CHECK ("order_index" >= 1);

-- Seed: each postseason's groups. A league or competition missing from this database is skipped.
CREATE TEMPORARY TABLE "seed_groups" ("sport_league_id" UUID, "competition_code" TEXT, "code" TEXT, "name" TEXT, "description" TEXT, "order_index" INT, "conference_code" TEXT) ON COMMIT DROP;
INSERT INTO "seed_groups" VALUES
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'AFC', 'AFC', 'The AFC''s seven playoff teams, seeded 1 to 7; the 1 seed has a bye.', 1, 'AFC'),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'NFC', 'NFC', 'The NFC''s seven playoff teams, seeded 1 to 7; the 1 seed has a bye.', 2, 'NFC'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'EAST', 'Eastern Conference', 'The Eastern Conference''s eight playoff teams, seeded 1 to 8; the 7 and 8 come from the play-in.', 1, 'EAST'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'WEST', 'Western Conference', 'The Western Conference''s eight playoff teams, seeded 1 to 8; the 7 and 8 come from the play-in.', 2, 'WEST'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'LEAGUE', 'WNBA', 'The WNBA''s eight playoff teams, seeded 1 to 8 across the league.', 1, NULL),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'NATIONAL', 'College Football Playoff', 'The College Football Playoff''s field, seeded 1 to 12 by the selection committee.', 1, NULL),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'AL', 'American League', 'The American League''s six postseason clubs, seeded 1 to 6; the 1 and 2 seeds have byes.', 1, 'AL'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'NL', 'National League', 'The National League''s six postseason clubs, seeded 1 to 6; the 1 and 2 seeds have byes.', 2, 'NL'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'EAST', 'Eastern Conference', 'The Eastern Conference''s eight playoff teams by bracket position 1 to 8, as the league publishes its bracket.', 1, 'EAST'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'WEST', 'Western Conference', 'The Western Conference''s eight playoff teams by bracket position 1 to 8, as the league publishes its bracket.', 2, 'WEST');

INSERT INTO "sport_league_competition_seed_groups" ("sport_league_id", "sport_league_competition_id", "code", "name", "description", "order_index", "conference_id", "updated_at")
SELECT g."sport_league_id", c."id", g."code", g."name", g."description", g."order_index", conf."id", CURRENT_TIMESTAMP
FROM "seed_groups" g
JOIN "sport_league_competitions" c ON c."sport_league_id" = g."sport_league_id" AND c."code" = g."competition_code"
LEFT JOIN "sport_league_conferences" conf ON conf."sport_league_id" = g."sport_league_id" AND conf."code" = g."conference_code";

-- Bracket seats: where each seed starts, by the league's published format, seed-only. A side no
-- seat seeds is fed by the previous round's winners through the generic advancement rule; a bye is
-- a seed seat on a later slot. A seat with no match waits out a reseeded slot's pairing (the NFL's
-- 1 seeds). The Season copy holds each Season's seats and the team holding each seed, set from the
-- feed's seed or by a root admin or skill from the published bracket, never derived.
-- CreateTable
CREATE TABLE "sport_league_competition_slot_bracket_seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_competition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "seed" INTEGER NOT NULL,
    "match_number" INTEGER,
    "starting_side_number" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_competition_slot_bracket_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sport_league_season_competition_slot_bracket_seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_id" UUID NOT NULL,
    "sport_league_competition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "sport_league_season_competition_slot_id" UUID NOT NULL,
    "definition_seat_id" UUID NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "seed" INTEGER NOT NULL,
    "match_number" INTEGER,
    "starting_side_number" INTEGER,
    "participant_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sport_league_season_competition_slot_bracket_seats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sport_league_competition_slot_bracket_seats_seed_group_idx" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_seed_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_slot_id", "seed_group_id", "seed");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_side_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_slot_id", "match_number", "starting_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_bracket_seats_slot_id_key" ON "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "sport_league_competition_slot_id", "id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_definition_seat_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_competition_id", "sport_league_competition_slot_id", "definition_seat_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_competition_slot_id", "sport_league_season_competition_slot_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_seed_group_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE INDEX "sport_league_season_slot_bracket_seats_team_idx" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_definition_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "definition_seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_seed_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "seed_group_id", "seed");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_side_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "match_number", "starting_side_number");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_team_key" ON "sport_league_season_competition_slot_bracket_seats"("sport_league_season_competition_slot_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_seed_groups_competition_id_key" ON "sport_league_competition_seed_groups"("sport_league_competition_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slots_competition_id_key" ON "sport_league_competition_slots"("sport_league_competition_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_season_competition_slots_definition_id_key" ON "sport_league_season_competition_slots"("sport_league_competition_slot_id", "id");

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_slot_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_competition_slot_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_competition_slot_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_definition_seat_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_competition_slot_id", "definition_seat_id") REFERENCES "sport_league_competition_slot_bracket_seats"("sport_league_competition_id", "sport_league_competition_slot_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_team_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checks: seeds, matches and sides count from 1, and a seat names its match and side together.
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_positive" CHECK ("seed" >= 1);
ALTER TABLE "sport_league_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_match_and_side" CHECK (("match_number" IS NULL) = ("starting_side_number" IS NULL) AND ("match_number" IS NULL OR ("match_number" >= 1 AND "starting_side_number" >= 1)));
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_seed_positive" CHECK ("seed" >= 1);
ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_match_and_side" CHECK (("match_number" IS NULL) = ("starting_side_number" IS NULL) AND ("match_number" IS NULL OR ("match_number" >= 1 AND "starting_side_number" >= 1)));

-- Seed: each postseason's seats, matches numbered in bracket order so the advancement rule holds
-- (two adjacent matches feed one; a bye's match takes the same-numbered match's winner). The
-- better seed starts on side 1. A league, competition or slot missing from this database is skipped.
CREATE TEMPORARY TABLE "seed_seats" ("sport_league_id" UUID, "competition_code" TEXT, "slot_key" TEXT, "group_code" TEXT, "seed" INT, "match_number" INT, "side_number" INT) ON COMMIT DROP;
INSERT INTO "seed_seats" VALUES
  -- NFL: the wild-card round 2 v 7, 3 v 6, 4 v 5 in each conference; the 1 seeds wait out the
  -- reseeded wild-card round.
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'AFC', 2, 1, 1), ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'AFC', 7, 1, 2),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'AFC', 3, 2, 1), ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'AFC', 6, 2, 2),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'AFC', 4, 3, 1), ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'AFC', 5, 3, 2),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'NFC', 2, 4, 1), ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'NFC', 7, 4, 2),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'NFC', 3, 5, 1), ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'NFC', 6, 5, 2),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'NFC', 4, 6, 1), ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'ROUND_OF_16', 'NFC', 5, 6, 2),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'QUARTERFINAL', 'AFC', 1, NULL, NULL),
  ('f91f2566-1978-4171-a706-ae417c4d601a', 'POSTSEASON', 'QUARTERFINAL', 'NFC', 1, NULL, NULL),
  -- NBA: each conference's first round 1 v 8, 4 v 5, 3 v 6, 2 v 7 (the 7 and 8 from the play-in).
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 1, 1, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 8, 1, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 4, 2, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 5, 2, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 3, 3, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 6, 3, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 2, 4, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 7, 4, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 1, 5, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 8, 5, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 4, 6, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 5, 6, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 3, 7, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 6, 7, 2),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 2, 8, 1), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 7, 8, 2),
  -- WNBA: one league-wide first round 1 v 8, 4 v 5, 3 v 6, 2 v 7.
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 1, 1, 1), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 8, 1, 2),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 4, 2, 1), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 5, 2, 2),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 3, 3, 1), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 6, 3, 2),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 2, 4, 1), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'POSTSEASON', 'QUARTERFINAL', 'LEAGUE', 7, 4, 2),
  -- MLB: in each league the Wild Card Series are 4 v 5 and 3 v 6; the 1 and 2 seeds have byes
  -- into the Division Series, meeting the 4/5 and 3/6 winners.
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'AL', 4, 1, 1), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'AL', 5, 1, 2),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'AL', 3, 2, 1), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'AL', 6, 2, 2),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'NL', 4, 3, 1), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'NL', 5, 3, 2),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'NL', 3, 4, 1), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'ROUND_OF_16', 'NL', 6, 4, 2),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'QUARTERFINAL', 'AL', 1, 1, 1), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'QUARTERFINAL', 'AL', 2, 2, 1),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'QUARTERFINAL', 'NL', 1, 3, 1), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'POSTSEASON', 'QUARTERFINAL', 'NL', 2, 4, 1),
  -- NHL: each conference's first round by bracket position 1 v 8, 4 v 5, 3 v 6, 2 v 7, the
  -- positions mapped from the league's published bracket.
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 1, 1, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 8, 1, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 4, 2, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 5, 2, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 3, 3, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 6, 3, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 2, 4, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'EAST', 7, 4, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 1, 5, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 8, 5, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 4, 6, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 5, 6, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 3, 7, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 6, 7, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 2, 8, 1), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'POSTSEASON', 'ROUND_OF_16', 'WEST', 7, 8, 2),
  -- CFP: the first round 8 v 9, 5 v 12, 6 v 11, 7 v 10; the top four have byes into the
  -- quarterfinals, meeting those winners in the order 1, 4, 3, 2.
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 8, 1, 1), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 9, 1, 2),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 5, 2, 1), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 12, 2, 2),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 6, 3, 1), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 11, 3, 2),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 7, 4, 1), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'ROUND_OF_16', 'NATIONAL', 10, 4, 2),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'QUARTERFINAL', 'NATIONAL', 1, 1, 1),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'QUARTERFINAL', 'NATIONAL', 4, 2, 1),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'QUARTERFINAL', 'NATIONAL', 3, 3, 1),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'CFP', 'QUARTERFINAL', 'NATIONAL', 2, 4, 1);

INSERT INTO "sport_league_competition_slot_bracket_seats" ("sport_league_competition_id", "sport_league_competition_slot_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT c."id", s."id", g."id", x."seed", x."match_number", x."side_number", CURRENT_TIMESTAMP
FROM "seed_seats" x
JOIN "sport_league_competitions" c ON c."sport_league_id" = x."sport_league_id" AND c."code" = x."competition_code"
JOIN "sport_league_competition_slots" s ON s."sport_league_competition_id" = c."id" AND s."key" = x."slot_key"
JOIN "sport_league_competition_seed_groups" g ON g."sport_league_competition_id" = c."id" AND g."code" = x."group_code";

-- Every existing Season slot of these definitions takes a copy of its seats, no team yet.
INSERT INTO "sport_league_season_competition_slot_bracket_seats" ("sport_league_id", "sport_league_competition_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id", "definition_seat_id", "seed_group_id", "seed", "match_number", "starting_side_number", "updated_at")
SELECT ss."sport_league_id", seat."sport_league_competition_id", seat."sport_league_competition_slot_id", ss."id", seat."id", seat."seed_group_id", seat."seed", seat."match_number", seat."starting_side_number", CURRENT_TIMESTAMP
FROM "sport_league_competition_slot_bracket_seats" seat
JOIN "sport_league_season_competition_slots" ss ON ss."sport_league_competition_slot_id" = seat."sport_league_competition_slot_id";
