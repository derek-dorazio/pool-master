-- #1361: a sweepstakes draw counts the receipts sweeps that failed to send its receipts, so the
-- sweep stops retrying a draw whose receipts can never send and clears its mark with a warning.

-- AlterTable
ALTER TABLE "contest_draws" ADD COLUMN     "receipts_failed_attempts" INTEGER NOT NULL DEFAULT 0;
