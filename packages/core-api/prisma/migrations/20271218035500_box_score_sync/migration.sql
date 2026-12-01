-- The gated box score fetch (#2026 part B): a BOX_SCORES sync kind and its SYNC_EVENT_BOX_SCORES
-- job, and the finding a stat correction after settlement raises. Enum values only; no row moves.
-- The schedule's missing BOX_SCORES policy reads as its default, as ROSTER's did.
ALTER TYPE "PrismaProviderSyncKind" ADD VALUE 'BOX_SCORES';
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'SYNC_EVENT_BOX_SCORES';
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'STATS_CHANGED_AFTER_SETTLEMENT';

-- The stat correction window (#2026 part B): how long after a player-pick contest settles its
-- Games' box scores are still read, so a provider's late correction is seen. A fact of each
-- provider league, edited on the Providers page; every league starts at five days, which covers a
-- football week's stat corrections.
ALTER TABLE "provider_leagues" ADD COLUMN "stat_correction_hours" INTEGER NOT NULL DEFAULT 120;
ALTER TABLE "provider_leagues" ALTER COLUMN "stat_correction_hours" DROP DEFAULT;
ALTER TABLE "provider_leagues"
  ADD CONSTRAINT "provider_leagues_stat_correction_hours_range" CHECK ("stat_correction_hours" BETWEEN 1 AND 720);
