-- #2476: a final game whose periods from the feed do not fit it (their count is not its slot's, or
-- they do not add up to its score) is its own finding, subject the provider's game id.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'PERIOD_SCORES_DISAGREE';
