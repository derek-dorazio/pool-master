-- #2165: the events sync reads each waiting week's poll from its provider and writes it once, whole.
-- POLL_MISSING: a week whose ranked contests wait on its poll, still with none a day before its first
-- game. It names its Season slot (no check constraint: the slot column is shared by many kinds).
-- WEEK_POLL_WAITING: the reason on an UNMAPPED_PARTICIPANT finding for a poll team that maps no
-- participant, which holds the whole poll until it is mapped.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'POLL_MISSING';

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingReason" ADD VALUE 'WEEK_POLL_WAITING';
