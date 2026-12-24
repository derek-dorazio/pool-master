-- #3688 (epic #3089): the versions an event's field is kept at on every API task, so the field
-- cache needs no TTL. One more on each write that changes an event's valuation or hand values
-- (field_version), or one of a participant's own facts (participants.version).
ALTER TABLE "sport_events" ADD COLUMN "field_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "participants" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
