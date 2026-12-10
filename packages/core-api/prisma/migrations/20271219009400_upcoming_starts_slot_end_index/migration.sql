-- Upcoming starts (#3065) reads the Season slots whose posted span meets its window, from their end.
CREATE INDEX "sport_league_season_competition_slots_ends_at_idx" ON "sport_league_season_competition_slots"("ends_at");
