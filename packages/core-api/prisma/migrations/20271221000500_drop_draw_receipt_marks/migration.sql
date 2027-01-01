-- A Sweepstakes draw queues its receipts job in its own transaction (#4468), so no sweep looks for
-- draws still owing them: the mark and its count of failed tries go. The foreign key and the index on
-- the mark go with the column.
ALTER TABLE "contest_draws" DROP COLUMN "receipts_pending_contest_season_slot_id",
  DROP COLUMN "receipts_failed_attempts";
