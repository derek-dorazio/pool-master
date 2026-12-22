-- #3499 (epic #3280): an override's field row is no longer deleted out from under it. A writer
-- keeps a row a standing override holds, and a deliberate delete removes the row's overrides
-- first as a named step (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
-- override*). The key refuses any other delete, so a writer that forgets fails loudly instead of
-- losing the admin's value and its history.

ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_sport_event_participant_id_fkey";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_sport_event_participant_id_fkey" FOREIGN KEY ("sport_event_participant_id") REFERENCES "sport_event_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
