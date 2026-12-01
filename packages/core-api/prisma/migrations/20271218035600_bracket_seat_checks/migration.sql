-- League model 10h.2c.1 (#2182): a draft postseason's empty bracket seats, as a ready check that
-- holds its release inside the automatic release window and as a finding, and a finding for seats
-- the advancement rule cannot read. No data moves.

-- AlterEnum
ALTER TYPE "PrismaReleaseCheckKey" ADD VALUE 'SEATS_FILLED' BEFORE 'CONTEST_SETUPS_ON';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'BRACKET_SEATS_EMPTY';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'BRACKET_SEATS_UNREADABLE';
