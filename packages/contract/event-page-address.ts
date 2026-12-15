import type { Sport } from './enums';

/** Where an event page lives: its sport and the three stored URL segments (#2042, #2466). */
export interface EventPageAddress {
  sport: Sport;
  /** The sport's stored URL segment: `football`. */
  sportUrlSegment: string;
  /** The page's sport league's stored URL segment, How to Play's `league=`: `nfl`. */
  sportLeagueUrlSegment: string;
  /** The page's stored URL segment, unique site-wide (#2414): `championship-weekend`. */
  urlSegment: string;
}

/**
 * An event page's address: `/play/football/nfl/championship-weekend`, from the three stored
 * segments, never from names or codes. The API returns it on each page, and emails link to it.
 */
export function buildEventPagePath(address: Pick<EventPageAddress, 'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>): string {
  return `/play/${address.sportUrlSegment}/${address.sportLeagueUrlSegment}/${address.urlSegment}`;
}

/**
 * Whether an offer's edition takes contests now. OPEN: Create contest would accept it (released,
 * field loaded, cutoff ahead; for a later-round bracket, that round's teams set). NOT_YET: the
 * edition is still to open. An edition past its cutoff is no state: the offer is left out.
 */
export const EventPageOfferState = {
  OPEN: 'OPEN',
  NOT_YET: 'NOT_YET',
} as const;
export type EventPageOfferState = (typeof EventPageOfferState)[keyof typeof EventPageOfferState];
