-- #3710: an event's location is a fed fact, as its venue is (#3285). The events sync writes the
-- feed's location, and a root admin's change of it on an event the sync keeps is an AdminOverride
-- keyed by the event: a fill where the feed sends none, which the feed's first location replaces,
-- and a correction where it differs, which the sync holds to while it stands.

-- AlterEnum
ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'EVENT_LOCATION';

-- An event's facts are keyed by the event. The fact is compared as text: a value added to an enum
-- cannot be used as one in the transaction that adds it.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_event_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_event_subject"
  CHECK (("fact"::text IN ('EVENT_NAME', 'EVENT_VENUE', 'EVENT_LOCATION')) = ("sport_event_id" IS NOT NULL));
