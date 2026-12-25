-- #2825: the commissioner notices sweep reaches the active leagues a page at a time; each page after
-- the first is a job of its own.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'COMMISSIONER_NOTICES_PAGE';
