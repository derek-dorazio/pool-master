-- #3386 (epic #3280): a seed group's provider value is unique per competition, not per provider
-- mapping. Two competitions of one league may name their groups by the same code (an "A" group in
-- each), and each competition's group then has its own row at the provider mapping, read by the
-- competition it is in. Every existing row stays unique under the wider key.

-- DropIndex
DROP INDEX "seed_group_provider_mappings_value_key";

-- CreateIndex
CREATE UNIQUE INDEX "seed_group_provider_mappings_competition_value_key" ON "sport_league_competition_seed_group_provider_mappings"("sport_league_provider_mapping_id", "sport_league_competition_id", "provider_value");
