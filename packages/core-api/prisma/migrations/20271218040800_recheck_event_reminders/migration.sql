-- League model 18.C (#2017): a write that may open a slot's pick window (its games set, or a
-- result sending a team on) queues a job that looks again at the entry reminders of the event's
-- open and live contests, so a slot's window-opened notice goes out on the next sweep.
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'RECHECK_EVENT_REMINDERS';
