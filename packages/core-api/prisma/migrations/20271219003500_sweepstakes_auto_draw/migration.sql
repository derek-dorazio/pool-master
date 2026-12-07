-- #2700: a Sweepstakes still undrawn as its cutoff comes is drawn automatically, by one job per
-- contest, and a draw that cannot deal its entries raises a finding.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'DRAW_SWEEPSTAKES';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SWEEPSTAKES_CANNOT_DRAW';
