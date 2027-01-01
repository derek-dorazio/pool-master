import { MatchFormat, type SportEventStatus } from '@poolmaster/contract';
import type { SportEventSlotDefinition } from './contest-management-types';
import { playsKnockoutRounds } from './template-coverage';
import { isEventReleased } from './sport-event-status';

/**
 * Whether an event is played as games between two sides (#698, #2008): some slot it covers is
 * HEAD_TO_HEAD, its slot definition's match format being the model home of how its games are
 * played. Such an event has its matches from the feed, cannot be released until every match has
 * its teams or an earlier match to fill them, and locks its seeds at release (the upset bonus reads
 * them). A golf tournament or a race covers FIELD slots only. Whether the matches form a bracket is
 * read from their links, not from here.
 */
export function eventPlaysMatches(event: { slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat'>[] }): boolean {
  return event.slotDefinitions.some((definition) => definition.matchFormat === MatchFormat.HEAD_TO_HEAD);
}

/**
 * Whether an event's seeds are locked (#698): a released event that plays matches, since the upset
 * bonus reads its seeds as they stood at release. The one rule a seed edit, the feed's field write
 * and the release's consequence (#3300) read.
 */
export function areEventSeedsLocked(event: { status: SportEventStatus; slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat'>[] }): boolean {
  return eventPlaysMatches(event) && isEventReleased(event);
}

/**
 * Whether some slot an event covers is played as a FIELD (#2227): a golf round or a race, every
 * competitor a side. Only such an event has FIELD matches, so a field read skips looking for them
 * on any other.
 */
export function eventPlaysField(event: { slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat'>[] }): boolean {
  return event.slotDefinitions.some((definition) => definition.matchFormat === MatchFormat.FIELD);
}

/**
 * Whether an event plays only rounds of games (#3278): it covers a slot, and every slot it covers is
 * played as games between two sides in no knockout round (`playsKnockoutRounds`), a week of games
 * or a group matchday. Its pairings are the feed's own games, so the reason a draft takes no results
 * (its bracket can still change) does not hold for it: such a draft takes the feed's scores
 * (`eventTakesScores`), and a reload of it keeps the Games already played.
 */
export function eventPlaysOnlyRoundsOfGames(event: { slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat' | 'slotKind'>[] }): boolean {
  return event.slotDefinitions.length > 0
    && event.slotDefinitions.every((definition) => definition.matchFormat === MatchFormat.HEAD_TO_HEAD && !playsKnockoutRounds(definition.slotKind));
}
