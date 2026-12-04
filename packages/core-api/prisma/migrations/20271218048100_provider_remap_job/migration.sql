-- Provider switch re-mapping (slice 28, #2032): a root admin queues one job that re-maps a sport
-- league's provider-keyed rows onto the provider league it will switch to.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'REMAP_PROVIDER';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'REMAP_MAPPING_MISSING';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'REMAP_GAME_UNMATCHED';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'REMAP_PLAYER_UNMATCHED';
