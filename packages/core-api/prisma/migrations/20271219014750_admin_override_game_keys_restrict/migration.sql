-- #3500 (epic #3280): an override's Game and Game side result are no longer deleted out from under
-- it, as #3499 did for its field row. A bracket reload keeps a match whose Game or side result an
-- override holds, and a deliberate delete removes those overrides first as a named step
-- (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*). The keys
-- refuse any other delete, so a writer that forgets fails loudly instead of losing the admin's
-- value and its history.

ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_sport_event_round_match_game_id_fkey";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_round_match_game_id_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_side_result_fkey";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_side_result_fkey" FOREIGN KEY ("sport_event_round_match_game_side_result_id") REFERENCES "sport_event_round_match_game_side_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
