import { EventGrouping, EventNameSetBy, SlotKind, type EventName, type EventNameFields } from '@poolmaster/contract';
import { EVENT_FACT_SYNC_KINDS, takesHandTestData, type HandEntryState } from './hand-entry';

/** A slot definition an event covers, as its shown name reads it. */
export interface EventNameSlot {
  readonly slotKind: SlotKind;
  readonly weekNumber: number | null;
}

/** Where a week event's name is read from: its league's name and the slot definitions it covers. */
export interface EventNameWeekSource {
  readonly leagueName: string;
  readonly slots: readonly EventNameSlot[];
}

/**
 * An event's shown name (#2314), the one computation every read calls: its stored name where it
 * has one (a competition's or slot's proper name, a tournament's feed name, a test event's name);
 * else, for a week event, which stores none, its league's name and its WEEK slot's number. An
 * event with neither is a broken row, and is refused rather than given a made-up name.
 */
export function eventNameOf(event: { readonly id: string; readonly name: string | null }, week: EventNameWeekSource | null): EventName {
  if (event.name !== null) return { name: event.name, weekName: null };
  const slot = week?.slots.find((each) => each.slotKind === SlotKind.WEEK && each.weekNumber !== null);
  if (week === null || slot?.weekNumber == null) throw new Error(`Sport event ${event.id} has no name and covers no week slot.`);
  return { name: null, weekName: { league: week.leagueName, weekNumber: slot.weekNumber } };
}

/**
 * What says who sets an event's own name: whether it is a test event, its competition, and for an
 * event of an EVENT_PER_SLOT competition the one slot it plays.
 */
export type EventNameShape =
  | {
    /** Whether it is a test event (#2004), and the kinds a provider feeds it by: a test event no provider names is named by the root admin who made it. */
    readonly handEntry: HandEntryState;
    readonly eventGrouping: typeof EventGrouping.EVENT_PER_SLOT;
    /** The kind of the one slot it plays. */
    readonly slotKind: SlotKind;
    /** That slot definition's proper name (Rose Bowl); null for none. */
    readonly slotName: string | null;
  }
  | {
    readonly handEntry: HandEntryState;
    readonly eventGrouping: typeof EventGrouping.ONE_EVENT;
    /** The competition's proper name, which names its one event (#2182); null for none. */
    readonly competitionName: string | null;
  };

/** Who sets an event's own name, with the name the model gives where the model sets it. */
export type EventNameSource =
  | { setBy: typeof EventNameSetBy.FEED | typeof EventNameSetBy.ADMIN }
  | { setBy: typeof EventNameSetBy.COMPETITION; name: string }
  | { setBy: typeof EventNameSetBy.SLOT_DEFINITION; name: string | null };

/**
 * Who sets an event's own name, the one answer (#2154, #2182, #2314, #3285): a slot's proper name
 * for a slot that is an event of its own (a bowl, or a week that has one); none for a nameless
 * week of an EVENT_PER_SLOT competition, named when read (`eventNameOf`); its competition's proper
 * name for a ONE_EVENT competition; otherwise the feed's own name for the event. A test event's is
 * its admin's. The events sync writes the model's name where it sets one, and a root admin's
 * correction of the name is offered only where the feed sets it, since an override of a name another
 * row owns would make a second owner of it.
 */
export function eventNameSourceOf(shape: EventNameShape): EventNameSource {
  if (takesHandTestData(shape.handEntry, EVENT_FACT_SYNC_KINDS)) return { setBy: EventNameSetBy.ADMIN };
  switch (shape.eventGrouping) {
    case EventGrouping.EVENT_PER_SLOT:
      if (shape.slotName !== null) return { setBy: EventNameSetBy.SLOT_DEFINITION, name: shape.slotName };
      // A WEEK slot's event stores no name (#2314): it is worded from its league and week when read.
      if (shape.slotKind === SlotKind.WEEK) return { setBy: EventNameSetBy.SLOT_DEFINITION, name: null };
      return { setBy: EventNameSetBy.FEED };
    case EventGrouping.ONE_EVENT:
      return shape.competitionName === null ? { setBy: EventNameSetBy.FEED } : { setBy: EventNameSetBy.COMPETITION, name: shape.competitionName };
  }
}

/**
 * Events in name order (#2314), without wording a week event's name: by stored name or league
 * name, then by week number, so "NFL" weeks sit together in week order.
 */
export function compareEventNames(left: EventNameFields, right: EventNameFields): number {
  const leftKey = left.name ?? left.weekName?.league ?? '';
  const rightKey = right.name ?? right.weekName?.league ?? '';
  return leftKey.localeCompare(rightKey) || (left.weekName?.weekNumber ?? 0) - (right.weekName?.weekNumber ?? 0);
}
