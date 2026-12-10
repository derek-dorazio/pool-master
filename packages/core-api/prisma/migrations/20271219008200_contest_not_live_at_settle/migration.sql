-- #2927: a settle job that finds a contest OPEN with no go-live job left to take it live raises an
-- error finding, since settling never takes a contest live.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'CONTEST_NOT_LIVE_AT_SETTLE';
