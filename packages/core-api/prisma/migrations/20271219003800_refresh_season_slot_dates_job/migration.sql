-- #2689: a write to an event's games queues one job that dates its Season slots from their placed Games.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'REFRESH_SEASON_SLOT_DATES';
