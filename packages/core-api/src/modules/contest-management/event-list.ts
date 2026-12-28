/**
 * Create contest's event list for one sport league (#3960): its events that can take a contest
 * now (Ready) and those that will soon (Coming soon), each with the contest types the league's
 * setups offer on it by the event-level rule. The same for every office league, so it is kept per
 * sport league (`ReadCache`); what one office league already runs on each is laid over it per
 * request, never kept with it.
 */
import { contestEventGroup, isLaterContestEvent, type ContestEventGroup, type ContestType, type EventWeekName } from '@poolmaster/shared/domain';
import type { EventLevelOffering, OfferableEvent } from './offerings';

/** An event as the list names it. */
export interface ListedEvent extends OfferableEvent {
  name: string | null;
  weekName: EventWeekName | null;
}

/** A contest type on a listed event, with the event-level offerings of it there: what the league's running contests are matched against. */
export interface ListedContestType {
  contestType: ContestType;
  offerings: EventLevelOffering[];
}

/** One event of the list: its group, the event, and its contest types in the offerings' order. */
export interface ContestEventListing {
  group: ContestEventGroup;
  event: ListedEvent;
  contestTypes: ListedContestType[];
}

/** The cached part of the list: its events, and the start of the soonest event left off for being further off. */
export interface ContestEventList {
  listings: ContestEventListing[];
  /** The soonest start among the Season's events left off only for being further off (`isLaterContestEvent`); null when none. */
  nextLaterStartDate: Date | null;
}

/**
 * The list (`contestEventListingsOf`) and the soonest later event's start, from the same
 * event-level offerings and events: nothing more is read for the date.
 */
export function contestEventListOf(offerings: readonly EventLevelOffering[], events: ReadonlyMap<string, ListedEvent>, now: Date): ContestEventList {
  const openingsByEvent = new Map<string, EventLevelOffering['opening'][]>();
  for (const offering of offerings) openingsByEvent.set(offering.sportEventId, [...(openingsByEvent.get(offering.sportEventId) ?? []), offering.opening]);
  const laterStarts = [...openingsByEvent.entries()].flatMap(([sportEventId, openings]) => {
    const event = events.get(sportEventId);
    return event !== undefined && isLaterContestEvent(openings, event.startDate, now) ? [event.startDate] : [];
  });
  const nextLaterStartDate = laterStarts.reduce<Date | null>((soonest, start) => (soonest === null || start < soonest ? start : soonest), null);
  return { listings: contestEventListingsOf(offerings, events, now), nextLaterStartDate };
}

/**
 * The listed events, soonest first (the offerings' order, `eventLevelOfferingsOf`), each in the
 * group `contestEventGroup` puts it in from its offerings' openings; an event it puts in none is
 * left out. Each event's contest types come in the order its offerings first name them.
 */
function contestEventListingsOf(offerings: readonly EventLevelOffering[], events: ReadonlyMap<string, ListedEvent>, now: Date): ContestEventListing[] {
  const byEvent = new Map<string, EventLevelOffering[]>();
  for (const offering of offerings) byEvent.set(offering.sportEventId, [...(byEvent.get(offering.sportEventId) ?? []), offering]);
  return [...byEvent.entries()].flatMap(([sportEventId, eventOfferings]) => {
    const event = events.get(sportEventId);
    if (event === undefined) return [];
    const group = contestEventGroup(eventOfferings.map((offering) => offering.opening), event.startDate, now);
    if (group === null) return [];
    const byType = new Map<ContestType, EventLevelOffering[]>();
    for (const offering of eventOfferings) byType.set(offering.contestType, [...(byType.get(offering.contestType) ?? []), offering]);
    return [{ group, event, contestTypes: [...byType.entries()].map(([contestType, typeOfferings]) => ({ contestType, offerings: typeOfferings })) }];
  });
}
