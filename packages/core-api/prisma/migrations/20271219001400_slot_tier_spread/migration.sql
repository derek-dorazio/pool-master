-- #1867: record how auto-tiering actually filled an event's field, at the layout's size or spread
-- evenly. Sets tiered before this stay null until they are next auto-tiered.

-- CreateEnum
CREATE TYPE "PrismaTierSpread" AS ENUM ('FIXED_SIZE', 'EVEN');

-- AlterTable
ALTER TABLE "sport_event_slots" ADD COLUMN     "tier_spread" "PrismaTierSpread";
