-- CLEAR_EVENT_PAGES (#3884): the job that clears the public event pages at the CDN once a change
-- they show has committed, queued by the event pages' domain event handler.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CLEAR_EVENT_PAGES';
