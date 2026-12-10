-- #3064 (epic #3063): the provider findings check flags a covered slot with no posted start once it
-- is due, a next-to-play Game with no kickoff, and a slot that started with no Game placed.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'START_TIME_MISSING';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'GAME_KICKOFF_MISSING';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SLOT_GAMES_NOT_PLACED_AT_START';
