/**
 * The clock passing an event's start, for a test that cannot wait for it (rules/testing-rules.md
 * §1B *Test data sets inputs, never computed values*). An event's dates are its Season slots'
 * (`eventDatesFromSlots`), so its slots' dates move, as the feed reports a kickoff, and the event's
 * dates are worked out from them again and written through the production repository, as the
 * events sync writes a moved event's.
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { eventDatesFromSlots, StartPrecision } from '@poolmaster/shared/domain';
import { PrismaSportEventRepository } from '../../packages/core-api/src/adapters/prisma-sport-catalog-repositories';
import { BEFORE_EVERY_LOCK, refreshEventLockRows } from './lock-rows';
import { PrismaSportLeagueSeasonRepository } from '../../packages/core-api/src/adapters/prisma-sport-league-season-repository';

/**
 * Moves every Season slot of the event by the same amount so its earliest starts at `startsAt`,
 * then the event's dates with them. Answers the event's new start and end.
 */
export async function moveEventStart(prisma: PrismaClient, sportEventId: string, startsAt: Date): Promise<{ startDate: Date; endDate: Date | null }> {
  const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { eventSlot: { sportEventId } },
    select: { id: true, startsAt: true, endsAt: true },
  });
  const before = eventDatesFromSlots(slots);
  if (before === null) throw new Error(`Sport event ${sportEventId} has no dated slot to move.`);
  const shift = startsAt.getTime() - before.startDate.getTime();
  const moved = (date: Date | null) => (date === null ? null : new Date(date.getTime() + shift));
  // The clock cannot pass a slot's start in a test, so the slots' dates move to it, as the events
  // sync records a rescheduled kickoff; a slot whose end is still open keeps it open.
  // An undated slot has nothing to move.
  const slotDates = slots.flatMap((slot) => (slot.startsAt === null ? [] : [{ seasonSlotId: slot.id, startsAt: new Date(slot.startsAt.getTime() + shift), endsAt: moved(slot.endsAt) }]));
  await new PrismaSportLeagueSeasonRepository(prisma).recordSyncedSlots({
    eventSlots: [], confirmedWindows: [],
    slotDates: slotDates.flatMap(({ endsAt, ...dates }) => (endsAt === null ? [] : [{ ...dates, endsAt }])),
  });
  const openEnded = slotDates.filter((dates) => dates.endsAt === null);
  for (const dates of openEnded) {
    // poolmaster-allow-query-in-loop: the event's handful of slots
    await prisma.sportLeagueSeasonCompetitionSlot.update({
      where: { id: dates.seasonSlotId },
      // poolmaster-allow-computed-write: a start with its end still open; the sync's write dates both ends from its games' kickoffs, and tests read the open end
      data: { startsAt: dates.startsAt },
    });
  }
  const after = eventDatesFromSlots(slots.map((slot) => ({ startsAt: moved(slot.startsAt), endsAt: moved(slot.endsAt) })));
  if (after === null) throw new Error(`Sport event ${sportEventId} lost its slots' dates.`);
  await new PrismaSportEventRepository(prisma).update(sportEventId, { startDate: after.startDate, endDate: after.endDate });
  // The locks move with the starts (#3078): the clock standing in for a test's, no lock has passed
  // until the dates move past it, so each follows its start as the lock-time job moves a lock ahead.
  await refreshEventLockRows(prisma, [sportEventId], BEFORE_EVERY_LOCK, 'queued');
  return after;
}

/**
 * The clock passing a Season slot's kickoffs (#3078): its Games' matches are fed kicked off a
 * minute before `at` (now by default), as the feed reports a kickoff, and the lock-time job locks
 * them and the slot there, queuing the go-live its moved lock asks for. Its contests then go live
 * at that lock, as they would once the clock reached it. The slot's own posted start is left as it was.
 */
export async function passSlotKickoffs(prisma: PrismaClient, sportEventId: string, seasonSlotId: string, at: Date = new Date()): Promise<void> {
  const kickedOff = new Date(at.getTime() - 60_000);
  await prisma.sportEventRoundMatch.updateMany({
    where: { sportEventId, sportEventRound: { eventSlot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } } },
    data: { scheduledDate: kickedOff, scheduledDatePrecision: StartPrecision.DATE_TIME },
  });
  await refreshEventLockRows(prisma, [sportEventId], BEFORE_EVERY_LOCK, 'queued');
}

/**
 * The clock passing one game's kickoff (#3078), as before its result comes in: the Match is fed
 * kicked off a minute before now, unless its kickoff has passed already, and the lock-time job locks
 * it there. The event's other games keep their kickoffs.
 */
export async function passMatchKickoff(prisma: PrismaClient, sportEventId: string, sportEventRoundMatchId: string): Promise<void> {
  const now = new Date();
  await prisma.sportEventRoundMatch.updateMany({
    where: { sportEventId, id: sportEventRoundMatchId, scheduledDate: { gt: now } },
    data: { scheduledDate: new Date(now.getTime() - 60_000), scheduledDatePrecision: StartPrecision.DATE_TIME },
  });
  await refreshEventLockRows(prisma, [sportEventId], BEFORE_EVERY_LOCK, 'queued');
}
