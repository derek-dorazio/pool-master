-- #3798: a scores batch the feed sends for a completed event past its correction window, every Game
-- of it decided, that differs from the stored results. It is refused, and raised as this WARNING,
-- one per event, in the existing sport_event_id column with reason_count the results that differ.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'FEED_CORRECTION_PAST_WINDOW';
