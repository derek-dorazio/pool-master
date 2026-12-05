import { EventGrouping, SlotKind } from './enums';

/**
 * A week event's name as its parts (#2314): its league's name and its slot's week number, which
 * screens and emails word through the display strings (`eventNameLabel`, "NFL Week 5"). The API
 * never words it.
 */
export interface EventWeekName {
  readonly league: string;
  readonly weekNumber: number;
}

/**
 * An event's shown name as data (#2314): exactly one of its stored name, or a week event's parts.
 * Worked out once, by `eventNameOf`, from what the model holds.
 */
export type EventName =
  | { readonly name: string; readonly weekName: null }
  | { readonly name: null; readonly weekName: EventWeekName };

/**
 * An event's shown name as a read carries it (#2314), from `eventNameOf`: exactly one of the two
 * is set. Ports, DTOs and screens carry these two fields wherever they carry an event's name.
 */
export interface EventNameFields {
  readonly name: string | null;
  readonly weekName: EventWeekName | null;
}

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
 * Whether the events sync stores no name for an event on a slot (#2314): a WEEK slot of an
 * EVENT_PER_SLOT competition, whose name is worked out when read.
 */
export function isWeekEventSlot(slot: { readonly eventGrouping: EventGrouping; readonly slotKind: SlotKind }): boolean {
  return slot.eventGrouping === EventGrouping.EVENT_PER_SLOT && slot.slotKind === SlotKind.WEEK;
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
