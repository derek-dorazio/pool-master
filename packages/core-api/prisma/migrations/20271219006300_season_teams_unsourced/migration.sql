-- #2907: a Season team row is written only for a team a game of the Season names. A Season whose
-- teams no game the events sync read names raises a warning instead of taking the teams list.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'SEASON_TEAMS_UNSOURCED';
