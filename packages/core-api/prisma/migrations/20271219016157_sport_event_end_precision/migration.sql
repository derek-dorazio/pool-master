-- How precise a sport event's end is (#3570): a day only, or a time of day, written with the end
-- from its latest slot end or the feed's end for a slotless event. A day-only end is read as the
-- end of that day in the sport league's time zone, never as 00:00 UTC.
ALTER TABLE "sport_events" ADD COLUMN "end_date_precision" "PrismaStartPrecision";

-- Only so the check below can be added over events ended before the column.
UPDATE "sport_events" SET "end_date_precision" = 'DATE_TIME' WHERE "end_date" IS NOT NULL;

-- The precision is set exactly when the end is.
ALTER TABLE "sport_events" ADD CONSTRAINT "sport_events_end_date_precision_check"
  CHECK (("end_date" IS NULL) = ("end_date_precision" IS NULL));
