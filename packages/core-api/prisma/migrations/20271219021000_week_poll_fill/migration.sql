-- #3898: a root admin fills a week's poll where its feed sent none. A fill, an AdminOverride keyed by
-- the week's Season slot, as a slot's start is (#3498). The week's poll rank rows hold the value; the
-- override says whose it is. A week's poll is written once, since members pick on the ranked slate
-- it sets (#2165): a fed poll never replaces the fill.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'WEEK_POLL';

-- The Season slot key now holds two facts. The fact is compared as text: a value added to an enum
-- cannot be used as one in the transaction that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_season_slot_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_season_slot_subject"
  CHECK (("fact"::text IN ('SEASON_SLOT_START', 'WEEK_POLL')) = ("season_slot_id" IS NOT NULL));
