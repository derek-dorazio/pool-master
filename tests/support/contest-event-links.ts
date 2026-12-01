import type { PrismaClient } from '@prisma/client';

/**
 * Removes every contest's link to the given sport events — its covered slots of theirs, each
 * entry's rows and frozen standings on those slots (which go with the slots) — so a test's cleanup can
 * delete the events. Since #713 those rows hold RESTRICT foreign keys to the event (a contest
 * no longer loses its event silently when the event goes), and a suite's own cleanup runs
 * before the shared one deletes the contests that hold them.
 */
export async function unlinkContestsFromSportEvents(prisma: PrismaClient, sportEventIds: readonly string[]): Promise<void> {
  if (sportEventIds.length === 0) {
    return;
  }
  // A contest covers the events' Season slots (#2014), whose event links the event's delete takes;
  // the entries' slot rows and slot standings on them cascade (#2016).
  await prisma.contestSeasonSlot.deleteMany({ where: { seasonSlot: { eventSlot: { sportEventId: { in: [...sportEventIds] } } } } });
}
