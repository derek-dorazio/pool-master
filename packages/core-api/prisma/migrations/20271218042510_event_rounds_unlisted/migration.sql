-- A field event whose feed lists no rounds yet waits for them (#2355): its finding.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_ROUNDS_UNLISTED';
