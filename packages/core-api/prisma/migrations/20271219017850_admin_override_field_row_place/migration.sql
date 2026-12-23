-- #3284 (epic #3280, slice 5, event standing): a field row's place in its event, as the feed states
-- it (the position and how it is shown, "T3"), is a fact a root admin may correct over the feed
-- where the event's place is fed. A standing is one per field row, so the override is keyed by the
-- field row and the table gains no column: the fact joins the pairing check of that key. A place
-- worked out from results is never a fact. The partial unique index of standing rows is per
-- (fact, key) already.

ALTER TYPE "PrismaAdminOverrideFact" ADD VALUE 'FIELD_ROW_PLACE';

-- A new enum value cannot be used in the transaction that adds it, so the check compares the
-- fact's text.
ALTER TABLE "admin_overrides" DROP CONSTRAINT "admin_overrides_field_row_subject";
ALTER TABLE "admin_overrides" ADD CONSTRAINT "admin_overrides_field_row_subject"
  CHECK (("fact"::text IN ('FIELD_ROW_RANKING', 'FIELD_ROW_SEED', 'FIELD_ROW_ODDS_TO_WIN', 'FIELD_ROW_STATUS', 'FIELD_ROW_PLACE')) = ("sport_event_participant_id" IS NOT NULL));
