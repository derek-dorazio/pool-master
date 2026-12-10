import type { EventWeekName } from '../domain/event-name';
import { displayString } from './display-strings';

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
