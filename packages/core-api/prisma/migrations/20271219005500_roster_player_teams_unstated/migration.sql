-- #2777: a roster that lists a player on several teams in the Season without saying which is
-- theirs now leaves the player off and raises a warning naming them.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'ROSTER_PLAYER_TEAMS_UNSTATED';
