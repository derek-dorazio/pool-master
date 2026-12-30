/**
 * Event names for the reads that select an event's own row rather than the whole `SportEvent`
 * (#2314): a week event stores no name, so its league and week number are read once, by event,
 * for the events among a read that have none. Every such read calls `eventNamesOf`; the rule
 * itself is `eventNameOf`.
 */
import type { EventNameRow } from '@poolmaster/shared/db';
import { eventNameOf, type SlotKind, type EventName } from '@poolmaster/shared/domain';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient } from '../core/repository-client';
import { WEEK_SLOT_WHERE } from './event-season-select';

/** A week event's league and WEEK slot, as `eventNameOf` reads them. */
interface WeekNameParts {
  id: string;
  leagueName: string;
  slot: { slotKind: SlotKind; weekNumber: number | null };
}

/**
 * The shown name of each of `events` (#2314), by event id. Events with a stored name are answered
 * from it; only those with none (week events) are read, in one batch remembered for the request,
 * so a read of named events costs no statement.
 */
export async function eventNamesOf(
  prisma: Pick<RepositoryClient, 'sportEventSlot'> | Pick<ClientFor<'events'>, 'sportEventSlot'>,
  events: readonly EventNameRow[],
): Promise<ReadonlyMap<string, EventName>> {
  const unnamed = [...new Set(events.filter((event) => event.name === null).map((event) => event.id))];
  const weeks = unnamed.length === 0 ? [] : await memoizedReadMany<WeekNameParts>(prisma, ReadMemoKey.sportEventWeekName, unnamed, async (ids) => {
    const rows = await prisma.sportEventSlot.findMany({
      where: { sportEventId: { in: [...ids] }, seasonSlot: WEEK_SLOT_WHERE },
      select: { sportEventId: true, seasonSlot: { select: { definition: { select: { slotKind: true, weekNumber: true, sportLeague: { select: { name: true } } } } } } },
    });
    return rows.map(({ sportEventId, seasonSlot: { definition } }) => ({
      id: sportEventId,
      leagueName: definition.sportLeague.name,
      slot: { slotKind: definition.slotKind, weekNumber: definition.weekNumber },
    }));
  });
  const weekOf = new Map(weeks.map((week) => [week.id, week]));
  return new Map(events.map((event) => {
    const week = weekOf.get(event.id);
    return [event.id, eventNameOf(event, week === undefined ? null : { leagueName: week.leagueName, slots: [week.slot] })] as const;
  }));
}

/** The shown name of one event read by `eventNamesOf`. */
export function eventNameIn(names: ReadonlyMap<string, EventName>, eventId: string): EventName {
  const name = names.get(eventId);
  if (name === undefined) throw new Error(`Sport event ${eventId} was not among the events whose names were read.`);
  return name;
}
