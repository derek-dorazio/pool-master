-- A covered slot whose play is over and which nothing settled (#3301), and a league whose current
-- Season is about to end with no next Season (#3303): two findings the provider findings check raises.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SLOT_NOT_SETTLED';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'NEXT_SEASON_MISSING';
