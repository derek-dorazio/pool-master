-- The gated box score fetch (#2026 part B): a BOX_SCORES sync kind and its SYNC_EVENT_BOX_SCORES
-- job, and the finding a stat correction after settlement raises. Enum values only; no row moves.
-- The schedule's missing BOX_SCORES policy reads as its default, as ROSTER's did.
ALTER TYPE "PrismaProviderSyncKind" ADD VALUE 'BOX_SCORES';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'SYNC_EVENT_BOX_SCORES';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'STATS_CHANGED_AFTER_SETTLEMENT';
