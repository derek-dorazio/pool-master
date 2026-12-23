-- #3653: a provider event whose feed states a round count our event cannot take (an event across
-- several head-to-head slots whose count is not its slot count, or a count that changed after the
-- event started or fell below the rounds it holds) is raised, never reconciled.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_ROUNDS_MISMATCH';
