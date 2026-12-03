-- #2431: the finding the events sync raises, for root admins only, when its feed no longer lists
-- an event an open or live contest covers, before the event starts.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'COVERED_EVENT_UNLISTED';
