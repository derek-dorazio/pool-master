-- #2853: the Sweepstakes receipts sweep queues one job per draw still owing receipts, instead of
-- sending every draw's receipts itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'SWEEPSTAKES_DRAW_RECEIPTS';
