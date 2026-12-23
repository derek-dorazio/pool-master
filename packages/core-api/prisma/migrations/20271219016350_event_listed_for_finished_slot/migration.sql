-- #3505: the feed lists an event for a Season slot a root admin already completed or cancelled.
-- A finished slot is final, so the import makes no event on it and raises this WARNING instead. It
-- names the slot in the existing season_slot_id column.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_LISTED_FOR_FINISHED_SLOT';
