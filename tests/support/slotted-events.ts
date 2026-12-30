/**
 * Test events made the way the system makes them (rules/testing-rules.md §1B *Test data sets
 * inputs, never computed values*). An event's dates are its Season slots' (`eventDatesFromSlots`)
 * and its rounds are its schedule laid over those slots (`dailyRoundSchedule`, `roundsInSlots`), so
 * a test gives the slots' dates and the round count, and the production code works out the rest
 * and writes it through the production repositories, as `SportEventService.createEditions` does.
 *
 * Test code only.
 */
import type { PrismaClient, SportEvent as SportEventRow, SportEventRound } from '@prisma/client';
import type { SportEventCreate } from '@poolmaster/shared/db';
import { createSportEventRow } from './sport-event-rows';
import { eventDatesFromSlots, SportEventStatus, type CompetitionFormat } from '@poolmaster/shared/domain';
import { dailyRoundSchedule, roundsInSlots } from '../../packages/core-api/src/modules/events/sport-event-round-service';
import type { EventEdition } from './event-edition';
import { refreshEventLockRows } from './lock-rows';
import { testSlotIdIn } from './test-slots';
import { adaptersOver, seedUnit } from './adapters-over';

/** One Season slot an event plays: its dates, which are the event's. */
export interface EventSlotDates {
  startsAt: Date;
  /** Null while its end is not known, which leaves the event's end open. */
  endsAt?: Date | null;
}

export interface SlottedEventInput extends EventEdition {
  /** Null for a nameless week event (#2314). */
  name: string | null;
  /** The Season slots it plays, each made now in its Season: one for most events. */
  slots: readonly [EventSlotDates, ...EventSlotDates[]];
  /** Its rounds, a day apart from its start in its one slot, or one in each of its slots. None by default. */
  rounds?: number;
  /** SCHEDULED (released) unless the test is about another status. */
  status?: SportEventStatus;
  venue?: string;
  location?: string;
  format?: CompetitionFormat;
  autoLifecycleEnabled?: boolean;
  /** Its id at its league's events provider, given as the events sync gives it in the insert (#2004). */
  providerRef?: SportEventCreate['providerRef'];
  /**
   * True makes its slots test slots, so it is a test event (made from the root admin's test
   * slots); false, the default, makes slots the sync keeps, so it is an event the sync made.
   */
  isTestData?: boolean;
}

/**
 * An event on Season slots of the given dates, with its dates and rounds worked out by the
 * production code from those slots. Answers the event's row.
 */
export async function createSlottedEvent(prisma: PrismaClient, input: SlottedEventInput): Promise<SportEventRow> {
  const seasonSlotIds: string[] = [];
  for (const slot of input.slots) {
    seasonSlotIds.push(await testSlotIdIn(prisma, input.sportLeagueId, input.sportLeagueSeasonId, slot.startsAt, slot.endsAt ?? null, input.isTestData ?? false));
  }
  return createEventOnSlots(prisma, { ...input, seasonSlotIds });
}

/**
 * An event on Season slots that are already made (a test slot, or a slot of a definition the test
 * set up), its dates and rounds worked out from theirs. Answers the event's row.
 */
export async function createEventOnSlots(
  prisma: PrismaClient,
  input: Omit<SlottedEventInput, 'slots' | 'isTestData'> & { seasonSlotIds: readonly string[] },
): Promise<SportEventRow> {
  const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { id: { in: [...input.seasonSlotIds] } },
    select: { id: true, startsAt: true, endsAt: true, endsAtPrecision: true },
  });
  const dates = eventDatesFromSlots(slots);
  if (dates === null) throw new Error(`Season slots ${input.seasonSlotIds.join(', ')} have no start to date an event by.`);
  const { sportEvents: events, bracketSeats } = adaptersOver(prisma);
  const event = await seedUnit(prisma, async () => {
    const created = await createSportEventRow(events, {
      name: input.name,
      venue: input.venue,
      location: input.location,
      format: input.format,
      startDate: dates.startDate,
      ...(dates.end !== null && { end: dates.end }),
      status: input.status ?? SportEventStatus.SCHEDULED,
      sportLeagueId: input.sportLeagueId,
      sportLeagueSeasonId: input.sportLeagueSeasonId,
      autoLifecycleEnabled: input.autoLifecycleEnabled ?? true,
      seasonSlotIds: input.seasonSlotIds,
      ...(input.providerRef !== undefined && { providerRef: input.providerRef }),
    });
    // A test event's play-in slots link to its own main-round seats, as the API's create links them (#3693).
    await bracketSeats.linkTestPlayInSlots([input.seasonSlotIds]);
    return created;
  });
  await createEventRounds(prisma, event.id, input.rounds ?? 0);
  // Its slots lock from their starts, as the lock-time job the event's creation queues locks them (#3078).
  await refreshEventLockRows(prisma, [event.id]);
  return prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id } });
}

/**
 * The event's round schedule, as an event is created with (`dailyRoundSchedule` over its slots,
 * `roundsInSlots`): `rounds` rounds a day apart in its one slot, or a round in each of its slots.
 * For an event that has none yet. Answers its rounds, round 1 first.
 */
export async function createEventRounds(prisma: PrismaClient, sportEventId: string, rounds: number): Promise<SportEventRound[]> {
  if (rounds === 0) return [];
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { startDate: true } });
  const slots = (await adaptersOver(prisma).sportEvents.findSlots([sportEventId])).get(sportEventId) ?? [];
  const schedule = roundsInSlots(dailyRoundSchedule(slots.length > 1 ? slots.length : rounds, event.startDate), slots);
  await seedUnit(prisma, async () => adaptersOver(prisma).sportEventRounds.createMany(schedule.map((round) => ({ sportEventId, ...round }))));
  return prisma.sportEventRound.findMany({ where: { sportEventId }, orderBy: { roundNumber: 'asc' } });
}

/** Moves the event's rounds to the dates given, round 1 first, as a root admin's reschedule does. */
export async function rescheduleEventRounds(prisma: PrismaClient, sportEventId: string, scheduledDates: readonly Date[]): Promise<void> {
  await seedUnit(prisma, async () => adaptersOver(prisma).sportEventRounds.reschedule(
    sportEventId,
    scheduledDates.map((scheduledDate, index) => ({ roundNumber: index + 1, scheduledDate })),
  ));
}
