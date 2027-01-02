/**
 * A contest picked slot by slot (pick'em, survivor): its weeks are its covered slots (#2016, 18.A0),
 * each played in one of its events. A weekly league's event plays one slot, so its week is the
 * event; a ONE_EVENT season's event plays every week, and a playoff's event each of its rounds, so
 * each of their slots is a week of its own. One read of the weeks for every board, screen and email.
 */
import { SportEventStatus, type Contest, type ContestCoveredSlot, type SportEvent } from '@poolmaster/shared/domain';
import { eventNameLabel, slotLabel } from '@poolmaster/shared/display-strings';

export interface ContestWeek<Event extends Pick<SportEvent, 'id' | 'name' | 'weekName' | 'startDate'> = SportEvent> {
  slot: ContestCoveredSlot;
  event: Event;
  /**
   * Whether the week is one of several covered slots of its event (a ONE_EVENT season's week, a
   * playoff's round, #785): the one place this is decided, which every screen and email reads.
   */
  roundOfEvent: boolean;
  /** What the week is called: its slot's label when it is one of several of its event, else the event's name (`eventNameLabel`, #2314). */
  name: string;
  /** The week's first kickoff: its slot's, else its event's while the sync has placed none. */
  startDate: Date;
}

/** The contest's weeks in play order: each slot it plays (`slotsPlayed`: none after the one it ended early on, #4625) that an event of `eventsById` plays. A covered slot no event plays yet is no week so far. */
export function contestWeeksOf<Event extends Pick<SportEvent, 'id' | 'name' | 'weekName' | 'startDate'>>(
  contest: Pick<Contest, 'coveredSlots'>,
  eventsById: ReadonlyMap<string, Event>,
): ContestWeek<Event>[] {
  const played = contest.coveredSlots.flatMap((slot) => {
    const event = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
    return event === undefined ? [] : [{ slot, event }];
  });
  const weeksOfEvent = new Map<string, number>();
  for (const { event } of played) weeksOfEvent.set(event.id, (weeksOfEvent.get(event.id) ?? 0) + 1);
  // Named by the whole coverage, so a playoff round keeps its name in a contest that ended on it.
  return played.filter(({ slot }) => !slot.isAfterEnd).map(({ slot, event }) => {
    // Every played event has a count here, so a round of its event is one of several weeks of it.
    const roundOfEvent = weeksOfEvent.get(event.id) !== 1;
    return { slot, event, roundOfEvent, name: roundOfEvent ? slotLabel(slot) : eventNameLabel(event), startDate: slot.startsAt ?? event.startDate };
  });
}

/**
 * A week's status as a board lists it: CANCELLED once the week itself is called off, whatever the
 * event that plays it does (it may play the season's other weeks), else its event's.
 */
export function boardWeekStatus({ event, cancelled }: { event: Pick<SportEvent, 'status'>; cancelled: boolean }): SportEventStatus {
  return cancelled ? SportEventStatus.CANCELLED : event.status;
}

/**
 * The week a weekly board opens on (#2695): the latest that has started, else the first; none for
 * a contest with no week. The one rule the pick'em and survivor boards both read.
 */
export function boardCurrentWeek<Week extends { started: boolean }>(weeks: readonly Week[]): Week | undefined {
  return [...weeks].reverse().find((week) => week.started) ?? weeks.at(0);
}

/**
 * Whether a weekly board's current week is being played (#3246): it has started and its board has
 * not decided it yet. Each board says when it decides a week: survivor once the week's outcome is
 * known, pick'em once the week settles. The one rule both boards answer, so no client works it out.
 */
export function boardCurrentWeekLive<Week extends { started: boolean }>(currentWeek: Week | undefined, decided: (week: Week) => boolean): boolean {
  return currentWeek !== undefined && currentWeek.started && !decided(currentWeek);
}
