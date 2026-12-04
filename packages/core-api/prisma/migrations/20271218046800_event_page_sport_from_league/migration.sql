-- #2414: an event page's sport is its sport league's, so `event_pages.sport` goes. With it goes
-- the key on (sport, url_segment); the URL segment is unique across every sport instead, so no
-- two pages can share an address. Creating the unique index fails, rather than guessing, if two
-- pages already share a URL segment.
DROP INDEX "event_pages_sport_url_segment_key";
ALTER TABLE "event_pages" DROP CONSTRAINT "event_pages_sport_fkey";
ALTER TABLE "event_pages" DROP COLUMN "sport";
CREATE UNIQUE INDEX "event_pages_url_segment_key" ON "event_pages"("url_segment");
