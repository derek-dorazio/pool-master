-- #2422: a roster's mapped team with no row in the Season's team list is its own finding,
-- subject its team participant, apart from UNMAPPED_PARTICIPANT (a team id nothing is mapped from).
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'ROSTER_TEAM_NOT_IN_SEASON';
