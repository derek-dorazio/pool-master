-- #2749: the seed group that plays a postseason match no seat and no link gives a group (the NFL's
-- Divisional and Conference Championship matches), so a reseeded bracket with bye seats can release.
-- CreateTable
CREATE TABLE "sport_league_competition_slot_match_seed_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sport_league_competition_id" UUID NOT NULL,
    "sport_league_competition_slot_id" UUID NOT NULL,
    "match_number" INTEGER NOT NULL,
    "seed_group_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sport_league_competition_slot_match_seed_groups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sport_league_competition_slot_match_seed_groups_slot_idx" ON "sport_league_competition_slot_match_seed_groups"("sport_league_competition_id", "sport_league_competition_slot_id");

-- CreateIndex
CREATE INDEX "sport_league_competition_slot_match_seed_groups_seed_group_idx" ON "sport_league_competition_slot_match_seed_groups"("sport_league_competition_id", "seed_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "sport_league_competition_slot_match_seed_groups_match_key" ON "sport_league_competition_slot_match_seed_groups"("sport_league_competition_slot_id", "match_number");

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_match_seed_groups" ADD CONSTRAINT "sport_league_competition_slot_match_seed_groups_slot_fkey" FOREIGN KEY ("sport_league_competition_id", "sport_league_competition_slot_id") REFERENCES "sport_league_competition_slots"("sport_league_competition_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sport_league_competition_slot_match_seed_groups" ADD CONSTRAINT "sport_league_competition_slot_match_seed_groups_seed_group_fkey" FOREIGN KEY ("sport_league_competition_id", "seed_group_id") REFERENCES "sport_league_competition_seed_groups"("sport_league_competition_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A match is numbered from 1, as its seats' are; the bracket rule refuses one past the slot's matches.
ALTER TABLE "sport_league_competition_slot_match_seed_groups" ADD CONSTRAINT "sport_league_competition_slot_match_seed_groups_match_number_check" CHECK ("match_number" >= 1);

-- NFL: the 1 seeds wait out Wild Card weekend on match-less seats, so no seat or link names the
-- group of a Divisional or Conference Championship match. Divisional 1-2 AFC, 3-4 NFC (Wild Card
-- matches 1-3 are the AFC's, 4-6 the NFC's); Conference Championship 1 AFC, 2 NFC. The Super Bowl
-- takes no row: it is league-wide (#2557).
INSERT INTO sport_league_competition_slot_match_seed_groups (sport_league_competition_id, sport_league_competition_slot_id, match_number, seed_group_id) VALUES
  ('1a6dcf4c-caee-4a75-9c12-5ce6c6fdb86f', '045f7db8-7dac-4cbf-a760-5b4a5803017e', 1, '00416637-9e1b-4c98-a75f-2d9c410a414b'),
  ('1a6dcf4c-caee-4a75-9c12-5ce6c6fdb86f', '045f7db8-7dac-4cbf-a760-5b4a5803017e', 2, '00416637-9e1b-4c98-a75f-2d9c410a414b'),
  ('1a6dcf4c-caee-4a75-9c12-5ce6c6fdb86f', '045f7db8-7dac-4cbf-a760-5b4a5803017e', 3, '23693af2-b28a-48ef-bcef-a23bac527b2b'),
  ('1a6dcf4c-caee-4a75-9c12-5ce6c6fdb86f', '045f7db8-7dac-4cbf-a760-5b4a5803017e', 4, '23693af2-b28a-48ef-bcef-a23bac527b2b'),
  ('1a6dcf4c-caee-4a75-9c12-5ce6c6fdb86f', '0fcdae1d-15a0-4d96-a70e-f8c88ee0cb90', 1, '00416637-9e1b-4c98-a75f-2d9c410a414b'),
  ('1a6dcf4c-caee-4a75-9c12-5ce6c6fdb86f', '0fcdae1d-15a0-4d96-a70e-f8c88ee0cb90', 2, '23693af2-b28a-48ef-bcef-a23bac527b2b');
