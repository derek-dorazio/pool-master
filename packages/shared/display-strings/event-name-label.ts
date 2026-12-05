import type { EventWeekName } from '../domain/event-name';
import { SlotKind } from '../domain/enums';
import { displayString, enumLabel } from './display-strings';

/**
 * What an event is called on every screen and email that shows one (#2314): its stored name, else
 * a week event's league and week number worded in the reader's language ("NFL Week 5"). The one
 * copy of the rule; the API sends the parts (`eventNameOf`) and never words them. An event with
 * neither breaks the API's contract, and is refused rather than shown blank.
 */
export function eventNameLabel(event: { readonly name: string | null; readonly weekName: EventWeekName | null }, locale?: string | null): string {
  if (event.name !== null) return event.name;
  if (event.weekName === null) throw new Error('An event name carries neither a name nor a week name.');
  return displayString('word.eventWeekName', { league: event.weekName.league, n: event.weekName.weekNumber }, locale);
}

/** One word of an event search (#2314): the text a stored or league name holds, and the week it names when it is a whole number. */
export interface EventSearchWord {
  readonly text: string;
  readonly weekNumber: number | null;
}

/**
 * An event search split into the words an event must each match (#2314), so the name a screen
 * shows ("NFL Week 5") finds a week event that stores none: a whole number is also a week number,
 * and the reader's word for a week (the WEEK slot kind's label) is left out, since a week event's
 * shown name always holds it. A search of only that word looks for it in stored names.
 */
export function eventSearchWords(q: string, locale?: string): EventSearchWord[] {
  const weekWord = enumLabel('SlotKind', SlotKind.WEEK, locale === undefined ? undefined : { locale }).toLocaleLowerCase();
  const words = q.trim().split(/\s+/).filter((word) => word.length > 0);
  const kept = words.filter((word) => word.toLocaleLowerCase() !== weekWord);
  return (kept.length === 0 ? words : kept).map((text) => ({ text, weekNumber: /^\d+$/.test(text) ? Number(text) : null }));
}
