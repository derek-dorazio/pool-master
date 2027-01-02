-- A contest that is decided before its last slot ends on the slot that decided it (#4625): a survivor
-- with one entry left, or none. Settlement saves the slot as it completes the contest.

ALTER TABLE "contests" ADD COLUMN "ended_early_on_contest_season_slot_id" UUID;

-- The slot is one the contest itself covers. A contest's delete takes its covered slots with it, so
-- the key is checked at the end of the statement (NO ACTION).
CREATE UNIQUE INDEX "contests_id_ended_early_on_contest_season_slot_id_key" ON "contests"("id", "ended_early_on_contest_season_slot_id");
ALTER TABLE "contests" ADD CONSTRAINT "contests_ended_early_on_fkey" FOREIGN KEY ("id", "ended_early_on_contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "contests" ADD CONSTRAINT "contests_ended_early_on_status_check" CHECK ("ended_early_on_contest_season_slot_id" IS NULL OR "status" = 'COMPLETED');
