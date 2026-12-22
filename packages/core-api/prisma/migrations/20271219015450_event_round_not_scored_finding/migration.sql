-- A completed event with a round the feed neither scored nor called off (#3523): a finding the
-- provider findings check raises, one per event and Season slot, counting the rounds.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_ROUND_NOT_SCORED';
ALTER TYPE "PrismaProviderSyncFindingReason" ADD VALUE 'ROUNDS_NOT_SCORED';
